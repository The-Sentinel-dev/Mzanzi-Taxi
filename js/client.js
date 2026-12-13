import { createMap, drawDrivers, drawPickups, drawRoutes, focusPoint } from "./map.js";
import {
  callRpc,
  distanceMeters,
  errorMessage,
  escapeHtml,
  formatRand,
  geolocationError,
  getCurrentPosition,
  requireSupabase,
  showMessage,
  startPolling,
} from "./supabase.js";

const CLIENT_LOCATION_OPTIONS = {
  enableHighAccuracy: false,
  maximumAge: 60000,
  timeout: 12000,
};

function isRideActive(ride) {
  return ride && ["requested", "accepted", "picked_up"].includes(ride.status);
}

function safeDate(value) {
  return value ? new Date(value).toLocaleString() : "—";
}

export function mountClientScreen(container, context) {
  container.innerHTML = `
    <header class="page-title">
      <h1>Find a taxi</h1>
      <p>Choose a fixed route and request a ride from a local driver.</p>
    </header>
    <div id="client-notice" class="notice" role="status" aria-live="polite"></div>
    <div class="layout layout-two">
      <section class="stack">
        <article class="card">
          <div class="card-header">
            <h2>Taxi routes and online drivers</h2>
          </div>
          <div id="client-map" class="map" aria-label="Map of routes and online taxi drivers"></div>
          <p class="hint">Tap a coloured route line to see its name and starting price.</p>
        </article>
        <article class="card">
          <div class="card-header">
            <h2>Request a ride</h2>
          </div>
          <div id="client-request-notice" class="notice" role="status" aria-live="polite"></div>
          <form id="client-request-form" class="form-grid">
            <label>Route
              <select id="client-route" required>
                <option value="">Loading routes…</option>
              </select>
            </label>
            <div>
              <h3>Optional extras</h3>
              <div id="client-extras" class="choice-list">
                <p class="muted">Loading price options…</p>
              </div>
              <p class="hint">Different taxis may have different extra prices. The driver locks the exact fare when accepting.</p>
            </div>
            <p id="client-estimate" class="stat">Choose a route for an estimate.</p>
            <p id="client-location-status" class="hint">Getting one location fix…</p>
            <button id="client-request-button" type="submit" disabled>Request a ride</button>
          </form>
        </article>
      </section>

      <section class="stack">
        <article class="card">
          <div class="card-header">
            <h2>Your ride</h2>
          </div>
          <div id="client-ride" class="item-list">
            <p class="muted">Loading your latest ride…</p>
          </div>
        </article>
        <article class="card">
          <div class="card-header">
            <div>
              <h2>Wallet</h2>
              <p class="hint">Test credits only. No real money is used.</p>
            </div>
            <button id="client-add-credits" class="secondary" type="button">Add R100 demo credits</button>
          </div>
          <div class="stat-row">
            <span id="client-wallet" class="stat">R0.00 demo credits</span>
          </div>
          <h3>Transaction history</h3>
          <div id="client-transactions" class="item-list">
            <p class="muted">Loading transactions…</p>
          </div>
        </article>
      </section>
    </div>`;

  const notice = container.querySelector("#client-notice");
  const requestNotice = container.querySelector("#client-request-notice");
  const routeSelect = container.querySelector("#client-route");
  const extrasBox = container.querySelector("#client-extras");
  const estimate = container.querySelector("#client-estimate");
  const requestButton = container.querySelector("#client-request-button");
  const locationStatus = container.querySelector("#client-location-status");
  const ridePanel = container.querySelector("#client-ride");
  const transactionsPanel = container.querySelector("#client-transactions");
  const wallet = container.querySelector("#client-wallet");

  let mapState = null;
  let routes = [];
  let priceOptions = [];
  let selectedRouteId = "";
  let selectedOptions = new Set();
  let latestRide = null;
  let driverName = "";
  let driverNameRideId = "";
  let loadingDriverNameRideId = "";
  let currentLocation = null;
  let pickupWatchId = null;
  let pickupUpdateRunning = false;
  let lastPickupSaved = null;
  let mounted = true;

  try {
    mapState = createMap(container.querySelector("#client-map"));
  } catch (error) {
    showMessage(notice, errorMessage(error), true);
  }

  function selectedRoute() {
    return routes.find((route) => route.id === selectedRouteId) || null;
  }

  function updateEstimate() {
    const route = selectedRoute();
    if (!route) {
      estimate.textContent = "Choose a route for an estimate.";
      return;
    }

    const selectedNames = [...selectedOptions];
    const ranges = new Map();
    priceOptions
      .filter((option) => selectedNames.includes(option.name))
      .forEach((option) => {
        const price = Number(option.extra_price);
        if (!ranges.has(option.name)) ranges.set(option.name, { minimum: price, maximum: price });
        else {
          const range = ranges.get(option.name);
          range.minimum = Math.min(range.minimum, price);
          range.maximum = Math.max(range.maximum, price);
        }
      });
    const minimumExtras = [...ranges.values()].reduce((total, range) => total + range.minimum, 0);
    const maximumExtras = [...ranges.values()].reduce((total, range) => total + range.maximum, 0);
    const low = Number(route.base_price) + minimumExtras;
    const high = Number(route.base_price) + maximumExtras;
    estimate.textContent =
      low === high
        ? `Starting estimate ${formatRand(low)} per seat`
        : `Starting estimate ${formatRand(low)}–${formatRand(high)} per seat`;
  }

  function selectRoute(route) {
    if (!route) return;
    selectedRouteId = route.id;
    routeSelect.value = route.id;
    updateEstimate();
  }

  function renderRoutes() {
    const previousSelection = selectedRouteId;
    routeSelect.innerHTML =
      '<option value="">Choose a fixed route</option>' +
      routes
        .map(
          (route) =>
            `<option value="${escapeHtml(route.id)}">${escapeHtml(route.name)} · from ${formatRand(route.base_price)}</option>`,
        )
        .join("");

    if (routes.some((route) => route.id === previousSelection)) {
      routeSelect.value = previousSelection;
    } else {
      selectedRouteId = routes[0]?.id || "";
      routeSelect.value = selectedRouteId;
    }
    if (mapState) drawRoutes(mapState, routes, selectRoute);
    updateEstimate();
  }

  function renderExtras() {
    const previous = selectedOptions;
    const grouped = new Map();
    priceOptions.forEach((option) => {
      if (!grouped.has(option.name)) {
        grouped.set(option.name, { name: option.name, minimum: Number(option.extra_price), maximum: Number(option.extra_price) });
      } else {
        const group = grouped.get(option.name);
        group.minimum = Math.min(group.minimum, Number(option.extra_price));
        group.maximum = Math.max(group.maximum, Number(option.extra_price));
      }
    });

    const extras = [...grouped.values()];
    if (!extras.length) {
      selectedOptions.clear();
      extrasBox.innerHTML = '<p class="muted">No extras have been set up yet.</p>';
      updateEstimate();
      return;
    }
    const availableNames = new Set(extras.map((option) => option.name));
    selectedOptions = new Set([...selectedOptions].filter((name) => availableNames.has(name)));

    extrasBox.innerHTML = extras
      .map((option) => {
        const priceText =
          option.minimum === option.maximum
            ? `+${formatRand(option.minimum)}`
            : `+${formatRand(option.minimum)}–${formatRand(option.maximum)}`;
        return `
          <label class="choice">
            <input type="checkbox" value="${escapeHtml(option.name)}" ${previous.has(option.name) ? "checked" : ""}>
            <span>${escapeHtml(option.name)} <span class="muted">${priceText}</span></span>
          </label>`;
      })
      .join("");
    updateEstimate();
  }

  function renderRide() {
    if (!latestRide) {
      ridePanel.innerHTML = '<p class="muted">No rides yet. Choose a route to get started.</p>';
      return;
    }

    const statusLabels = {
      requested: "Waiting for a driver",
      accepted: "Driver accepted",
      picked_up: "Passenger picked up",
      completed: "Ride finished and paid",
      cancelled: "Ride cancelled",
    };
    const fare =
      latestRide.fare == null
        ? "Fare will be locked when a driver accepts"
        : `Locked fare ${formatRand(latestRide.fare)} per seat`;
    const driverLine = latestRide.driver_id
      ? `<p>Driver: ${escapeHtml(driverName || "Assigned driver")}</p>`
      : "";
    const cancelButton =
      ["requested", "accepted"].includes(latestRide.status)
        ? `<button class="danger" id="client-cancel-ride" type="button">Cancel before pickup</button>`
        : "";

    ridePanel.innerHTML = `
      <div class="list-item">
        <h3>${escapeHtml(statusLabels[latestRide.status] || latestRide.status)}</h3>
        <p>Route: ${escapeHtml(latestRide.route_name || "Taxi route")}</p>
        ${driverLine}
        <p>${escapeHtml(fare)}</p>
        <p>Requested: ${escapeHtml(safeDate(latestRide.requested_at))}</p>
        ${cancelButton}
      </div>`;

    const cancel = container.querySelector("#client-cancel-ride");
    if (cancel) {
      cancel.addEventListener("click", async () => {
        cancel.disabled = true;
        try {
          await callRpc("cancel_ride", { p_ride_id: latestRide.id });
          showMessage(requestNotice, "Ride cancelled. No demo credits were charged.");
          await refresh();
        } catch (error) {
          showMessage(requestNotice, errorMessage(error), true);
          cancel.disabled = false;
        }
      });
    }

    const activePickupRide = ["requested", "accepted"].includes(latestRide.status);
    if (activePickupRide) {
      drawPickups(mapState, [
        {
          lat: latestRide.pickup_lat,
          lng: latestRide.pickup_lng,
          label: "Your saved pickup spot",
        },
      ]);
      focusPoint(mapState, latestRide.pickup_lat, latestRide.pickup_lng, 15);
      lastPickupSaved = { lat: latestRide.pickup_lat, lng: latestRide.pickup_lng };
    } else {
      stopPickupWatch();
      drawPickups(mapState, []);
    }

    if (
      latestRide.driver_id &&
      driverNameRideId !== latestRide.id &&
      loadingDriverNameRideId !== latestRide.id
    ) {
      void loadDriverName(latestRide.id);
    }
    updateRequestAvailability();
  }

  function updateRequestAvailability() {
    const active = isRideActive(latestRide);
    requestButton.disabled = active || !currentLocation || !selectedRouteId;
    if (!currentLocation) {
      locationStatus.textContent =
        "A location fix is needed to request a ride. Your location is not saved until you make a request.";
    } else if (active) {
      locationStatus.textContent = "Your pickup is saved for this active ride only.";
    } else {
      locationStatus.textContent = "Location ready. It will be saved only if you request a ride.";
    }
  }

  async function loadDriverName(rideId) {
    if (!mounted || !rideId) return;
    loadingDriverNameRideId = rideId;
    try {
      const name = await callRpc("get_ride_driver_name", { p_ride_id: rideId });
      if (latestRide?.id === rideId) {
        driverName = name;
        driverNameRideId = rideId;
        renderRide();
      }
    } catch (error) {
      // The driver may not have accepted yet; the ride card updates on the next poll.
      if (latestRide?.status !== "requested") {
        showMessage(requestNotice, errorMessage(error), true);
      }
    } finally {
      if (loadingDriverNameRideId === rideId) loadingDriverNameRideId = "";
    }
  }

  async function refreshTransactions() {
    const client = requireSupabase();
    const { data, error } = await client
      .from("transactions")
      .select("amount,type,created_at")
      .eq("user_id", context.userId)
      .order("created_at", { ascending: false })
      .limit(8);
    if (error) throw error;

    if (!data.length) {
      transactionsPanel.innerHTML = '<p class="muted">No transactions yet.</p>';
      return;
    }

    transactionsPanel.innerHTML = data
      .map(
        (transaction) => `
          <div class="list-item">
            <p><strong>${escapeHtml(transaction.type.replaceAll("_", " "))}</strong></p>
            <p>${formatRand(transaction.amount)} · ${escapeHtml(safeDate(transaction.created_at))}</p>
          </div>`,
      )
      .join("");
  }

  async function loadLatestRide() {
    const client = requireSupabase();
    const { data, error } = await client
      .from("rides")
      .select("*, routes(name)")
      .eq("client_id", context.userId)
      .order("requested_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    latestRide = data ? { ...data, route_name: data.routes?.name } : null;
  }

  async function refresh() {
    if (!mounted) return;
    try {
      const client = requireSupabase();
      const [routeResult, optionResult, locationResult] = await Promise.all([
        client.from("routes").select("id,name,base_price,path").order("name"),
        client.from("price_options").select("name,extra_price"),
        client
          .from("locations")
          .select("driver_id,lat,lng,updated_at,is_online")
          .eq("is_online", true)
          .gt("updated_at", new Date(Date.now() - 60000).toISOString()),
      ]);
      if (routeResult.error) throw routeResult.error;
      if (optionResult.error) throw optionResult.error;
      if (locationResult.error) throw locationResult.error;

      routes = routeResult.data || [];
      priceOptions = optionResult.data || [];
      renderRoutes();
      renderExtras();
      if (mapState) drawDrivers(mapState, locationResult.data || []);

      const oldRideId = latestRide?.id;
      const oldDriverId = latestRide?.driver_id;
      await loadLatestRide();
      if (latestRide?.id !== oldRideId || latestRide?.driver_id !== oldDriverId) {
        driverName = "";
        driverNameRideId = "";
        loadingDriverNameRideId = "";
      }
      renderRide();

      await context.refreshProfile();
      wallet.textContent = `${formatRand(context.profile.balance)} demo credits`;
      await refreshTransactions();
      updateRequestAvailability();
      showMessage(notice, "");
      syncPickupWatch();
    } catch (error) {
      showMessage(notice, errorMessage(error), true);
    }
  }

  function getCurrentClientFix() {
    showMessage(requestNotice, "Finding your location…");
    locationStatus.textContent = "Getting a balanced-accuracy location fix…";
    getCurrentPosition(CLIENT_LOCATION_OPTIONS)
      .then((position) => {
        currentLocation = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
        };
        if (mapState) {
          drawPickups(mapState, [{ ...currentLocation, label: "Your current location" }]);
          focusPoint(mapState, currentLocation.lat, currentLocation.lng, 15);
        }
        showMessage(requestNotice, "");
        updateRequestAvailability();
      })
      .catch((error) => {
        locationStatus.textContent = geolocationError(error);
        showMessage(requestNotice, geolocationError(error), true);
        updateRequestAvailability();
      });
  }

  function stopPickupWatch() {
    if (pickupWatchId !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(pickupWatchId);
    }
    pickupWatchId = null;
  }

  function syncPickupWatch() {
    const shouldWatch =
      isRideActive(latestRide) && ["requested", "accepted"].includes(latestRide.status);
    if (!shouldWatch) {
      stopPickupWatch();
      return;
    }
    if (pickupWatchId !== null || !navigator.geolocation) return;

    // A client is watched only while a request is active and only to refresh
    // that request's pickup after they move more than 30 metres.
    pickupWatchId = navigator.geolocation.watchPosition(
      async (position) => {
        currentLocation = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
        };
        updateRequestAvailability();
        if (!latestRide || !lastPickupSaved || pickupUpdateRunning) return;
        if (distanceMeters(lastPickupSaved, currentLocation) <= 30) return;

        pickupUpdateRunning = true;
        try {
          const updated = await callRpc("update_pickup", {
            p_ride_id: latestRide.id,
            p_pickup_lat: currentLocation.lat,
            p_pickup_lng: currentLocation.lng,
          });
          latestRide = { ...latestRide, ...updated };
          lastPickupSaved = { ...currentLocation };
          renderRide();
        } catch (error) {
          showMessage(requestNotice, errorMessage(error), true);
        } finally {
          pickupUpdateRunning = false;
        }
      },
      (error) => showMessage(requestNotice, geolocationError(error), true),
      CLIENT_LOCATION_OPTIONS,
    );
  }

  routeSelect.addEventListener("change", () => {
    selectedRouteId = routeSelect.value;
    updateEstimate();
    updateRequestAvailability();
  });
  extrasBox.addEventListener("change", (event) => {
    const checkbox = event.target;
    if (!(checkbox instanceof HTMLInputElement)) return;
    if (checkbox.checked) selectedOptions.add(checkbox.value);
    else selectedOptions.delete(checkbox.value);
    updateEstimate();
  });

  container.querySelector("#client-request-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const route = selectedRoute();
    if (!route || !currentLocation) {
      showMessage(requestNotice, "Choose a route and allow location access first.", true);
      return;
    }
    requestButton.disabled = true;
    showMessage(requestNotice, "Sending your ride request…");
    try {
      await callRpc("request_ride", {
        p_route_id: route.id,
        p_selected_options: [...selectedOptions],
        p_pickup_lat: currentLocation.lat,
        p_pickup_lng: currentLocation.lng,
      });
      showMessage(requestNotice, "Request sent. Your pickup spot is saved only for this active ride.");
      lastPickupSaved = { ...currentLocation };
      await refresh();
    } catch (error) {
      showMessage(requestNotice, errorMessage(error), true);
      updateRequestAvailability();
    }
  });

  container.querySelector("#client-add-credits").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await callRpc("add_test_credits");
      await refresh();
      showMessage(notice, "R100 demo credits added. No real money was charged.");
    } catch (error) {
      showMessage(notice, errorMessage(error), true);
    } finally {
      button.disabled = false;
    }
  });

  currentLocation = null;
  getCurrentClientFix();
  void refresh();
  const stopPolling = startPolling(refresh);

  return () => {
    mounted = false;
    stopPolling();
    stopPickupWatch();
  };
}

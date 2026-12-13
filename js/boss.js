import { createMap, drawDrivers, drawRoutes } from "./map.js";
import {
  callRpc,
  errorMessage,
  escapeHtml,
  formatRand,
  requireSupabase,
  showMessage,
  startPolling,
} from "./supabase.js";

function isFresh(location) {
  return location?.is_online &&
    Date.now() - new Date(location.updated_at).getTime() < 60000;
}

function dateLabel(value) {
  return value ? new Date(value).toLocaleString() : "—";
}

export function mountBossScreen(container, context) {
  container.innerHTML = `
    <header class="page-title">
      <h1>Taxi boss dashboard</h1>
      <p>Manage your drivers, agreed route prices, and demo-credit earnings.</p>
    </header>
    <div id="boss-notice" class="notice" role="status" aria-live="polite"></div>
    <div class="layout layout-two">
      <section class="stack">
        <article class="card">
          <div class="card-header">
            <div>
              <h2>Your taxi boss code</h2>
              <p class="hint">Give this code to drivers who should join your taxi group.</p>
            </div>
            <button id="boss-copy-code" class="secondary" type="button">Copy code</button>
          </div>
          <p id="boss-code" class="stat">${escapeHtml(context.profile.boss_code || "No code available")}</p>
        </article>
        <article class="card">
          <div class="card-header"><h2>Your drivers live map</h2></div>
          <div id="boss-map" class="map" aria-label="Map of this boss's drivers only"></div>
          <p class="hint">Positions older than 60 seconds are shown as offline.</p>
          <div id="boss-driver-list" class="item-list">
            <p class="muted">Loading your drivers…</p>
          </div>
        </article>
        <article class="card">
          <div class="card-header"><h2>Your cut per completed ride</h2></div>
          <form id="boss-cut-form" class="form-grid">
            <label>Cut type
              <select name="cut_type" id="boss-cut-type">
                <option value="percentage">Percentage of fare</option>
                <option value="fixed">Fixed rand amount per ride</option>
              </select>
            </label>
            <label id="boss-cut-label">Cut value
              <input name="cut_value" id="boss-cut-value" type="number" min="0" step="0.01" required>
            </label>
            <p class="hint">A fixed amount is capped at the fare. Your cut is credited when the ride is finished.</p>
            <button type="submit">Save cut</button>
          </form>
        </article>
      </section>

      <section class="stack">
        <article class="card">
          <div class="card-header"><h2>Route prices</h2></div>
          <p class="hint">These prices apply to drivers who joined with your boss code.</p>
          <div id="boss-route-prices" class="item-list">
            <p class="muted">Loading routes…</p>
          </div>
        </article>
        <article class="card">
          <div class="card-header"><h2>Taxi price options</h2></div>
          <form id="boss-option-form" class="inline-form">
            <label>Option name
              <input name="name" type="text" maxlength="60" placeholder="Luggage" required>
            </label>
            <label>Extra price (R)
              <input name="extra_price" type="number" min="0" step="0.01" placeholder="5.00" required>
            </label>
            <button type="submit">Add option</button>
          </form>
          <div id="boss-options" class="item-list"></div>
        </article>
        <article class="card">
          <div class="card-header">
            <div>
              <h2>Wallet</h2>
              <p class="hint">Taxi earnings are demo credits only.</p>
            </div>
          </div>
          <span id="boss-wallet" class="stat">R0.00 demo credits</span>
          <h3>Earnings by driver</h3>
          <div id="boss-earnings" class="item-list">
            <p class="muted">Loading earnings…</p>
          </div>
          <h3>Transaction history</h3>
          <div id="boss-transactions" class="item-list">
            <p class="muted">Loading transactions…</p>
          </div>
        </article>
      </section>
    </div>`;

  const notice = container.querySelector("#boss-notice");
  const driverList = container.querySelector("#boss-driver-list");
  const routePriceBox = container.querySelector("#boss-route-prices");
  const optionsBox = container.querySelector("#boss-options");
  const wallet = container.querySelector("#boss-wallet");
  const earningsBox = container.querySelector("#boss-earnings");
  const transactionsBox = container.querySelector("#boss-transactions");
  const cutType = container.querySelector("#boss-cut-type");
  const cutForm = container.querySelector("#boss-cut-form");

  let mapState = null;
  let routes = [];
  let drivers = [];
  let routePrices = [];
  let priceOptions = [];
  let locations = [];
  let activeRides = [];
  let routeFormSignature = "";
  let optionSignature = "";
  let cutInitialValue = "";
  let isMounted = true;

  try {
    mapState = createMap(container.querySelector("#boss-map"));
  } catch (error) {
    showMessage(notice, errorMessage(error), true);
  }

  function updateCutField(value = context.profile.cut_value) {
    const label = container.querySelector("#boss-cut-label");
    const fieldValue = value ?? "";
    label.innerHTML =
      cutType.value === "percentage"
        ? `Cut percentage (%)<input name="cut_value" id="boss-cut-value" type="number" min="0" max="100" step="0.01" required value="${escapeHtml(fieldValue)}">`
        : `Fixed cut (R)<input name="cut_value" id="boss-cut-value" type="number" min="0" step="0.01" required value="${escapeHtml(fieldValue)}">`;
  }

  function renderCutForm(profile) {
    const signature = `${profile.cut_type}:${profile.cut_value}`;
    if (signature === cutInitialValue) return;
    cutInitialValue = signature;
    cutType.value = profile.cut_type;
    updateCutField(profile.cut_value);
  }

  function renderRoutePrices() {
    const signature = JSON.stringify({
      routes: routes.map((route) => [route.id, route.name, route.base_price]),
      prices: routePrices.map((price) => [price.route_id, price.price]),
    });
    if (signature === routeFormSignature) return;
    routeFormSignature = signature;

    routePriceBox.innerHTML = routes.length
      ? routes
          .map((route) => {
            const price = routePrices.find((item) => item.route_id === route.id);
            return `
              <form class="route-price-row" data-route-price-form="${escapeHtml(route.id)}">
                <span>${escapeHtml(route.name)} <span class="hint">(base ${formatRand(route.base_price)})</span></span>
                <input aria-label="${escapeHtml(route.name)} price in rand" type="number" name="price" min="0" step="0.01" value="${escapeHtml(price?.price ?? route.base_price)}" required>
                <button type="submit">Save</button>
              </form>`;
          })
          .join("")
      : '<p class="muted">No routes have been added yet.</p>';

    routePriceBox.querySelectorAll("[data-route-price-form]").forEach((form) => {
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const button = form.querySelector("button");
        button.disabled = true;
        try {
          const value = Number(new FormData(form).get("price"));
          await callRpc("set_route_price", {
            p_route_id: form.dataset.routePriceForm,
            p_price: value,
          });
          showMessage(notice, "Route price saved for your taxi group.");
          routeFormSignature = "";
          await refresh();
        } catch (error) {
          showMessage(notice, errorMessage(error), true);
          button.disabled = false;
        }
      });
    });
  }

  function renderOptions() {
    const signature = JSON.stringify(priceOptions.map((option) => [option.name, option.extra_price]));
    if (signature === optionSignature) return;
    optionSignature = signature;
    optionsBox.innerHTML = priceOptions.length
      ? priceOptions
          .map(
            (option) => `
              <div class="list-item">
                <p><strong>${escapeHtml(option.name)}</strong></p>
                <p>Extra ${formatRand(option.extra_price)}</p>
              </div>`,
          )
          .join("")
      : '<p class="muted">No extra options set up yet.</p>';
  }

  function routeForDriver(driverId) {
    const activeRoutes = [
      ...new Set(
        activeRides
          .filter((ride) => ride.driver_id === driverId && ["accepted", "picked_up"].includes(ride.status))
          .map((ride) => routes.find((route) => route.id === ride.route_id)?.name)
          .filter(Boolean),
      ),
    ];
    return activeRoutes.length ? activeRoutes.join(", ") : "No active route";
  }

  function locationForDriver(driverId) {
    return locations.find((location) => location.driver_id === driverId);
  }

  function driverIsOnline(driverId) {
    return isFresh(locationForDriver(driverId));
  }

  function renderDrivers() {
    if (!drivers.length) {
      driverList.innerHTML = '<p class="muted">No drivers have joined your group yet.</p>';
      if (mapState) drawDrivers(mapState, []);
      return;
    }

    driverList.innerHTML = drivers
      .map((driver) => {
        const location = locationForDriver(driver.id);
        const online = driverIsOnline(driver.id);
        const speed =
          online && location?.speed != null
            ? `${(Number(location.speed) * 3.6).toFixed(0)} km/h`
            : "—";
        const route = routeForDriver(driver.id);
        return `
          <div class="list-item">
            <h3>${escapeHtml(driver.name)}</h3>
            <p>Status: ${online ? "Online" : "Offline"}</p>
            <p>Speed: ${speed}</p>
            <p>Current route: ${escapeHtml(route)}</p>
          </div>`;
      })
      .join("");

    const positionRows = drivers
      .map((driver) => {
        const location = locationForDriver(driver.id);
        if (!location || location.lat == null || location.lng == null) return null;
        const online = driverIsOnline(driver.id);
        const speed =
          online && location.speed != null
            ? `${(Number(location.speed) * 3.6).toFixed(0)} km/h`
            : "—";
        return {
          driver_id: driver.id,
          lat: location.lat,
          lng: location.lng,
          label: `${driver.name} · ${online ? "Online" : "Offline"} · ${speed} · ${routeForDriver(driver.id)}`,
        };
      })
      .filter(Boolean);
    if (mapState) {
      drawDrivers(
        mapState,
        positionRows,
        Object.fromEntries(positionRows.map((row) => [row.driver_id, row.label])),
      );
    }
  }

  function renderEarnings() {
    const totals = new Map(
      drivers.map((driver) => [
        driver.id,
        { name: driver.name, count: 0, driverPay: 0, bossCut: 0 },
      ]),
    );
    activeRides
      .filter((ride) => ride.status === "completed")
      .forEach((ride) => {
        const total = totals.get(ride.driver_id);
        if (!total) return;
        total.count += 1;
        total.driverPay += Number(ride.driver_pay || 0);
        total.bossCut += Number(ride.cut_amount || 0);
      });

    const entries = [...totals.values()];
    earningsBox.innerHTML = entries.length
      ? entries
          .map(
            (entry) => `
              <div class="list-item">
                <h3>${escapeHtml(entry.name)}</h3>
                <p>${entry.count} completed trips</p>
                <p>Driver earnings: ${formatRand(entry.driverPay)} demo credits</p>
                <p>Boss cut: ${formatRand(entry.bossCut)} demo credits</p>
              </div>`,
          )
          .join("")
      : '<p class="muted">No driver earnings to show yet.</p>';
  }

  async function loadTransactions() {
    const client = requireSupabase();
    const { data, error } = await client
      .from("transactions")
      .select("amount,type,created_at")
      .eq("user_id", context.userId)
      .order("created_at", { ascending: false })
      .limit(8);
    if (error) throw error;

    transactionsBox.innerHTML = data.length
      ? data
          .map(
            (entry) => `
              <div class="list-item">
                <p><strong>${escapeHtml(entry.type.replaceAll("_", " "))}</strong></p>
                <p>${formatRand(entry.amount)} · ${escapeHtml(dateLabel(entry.created_at))}</p>
              </div>`,
          )
          .join("")
      : '<p class="muted">No transactions yet.</p>';
  }

  async function refresh() {
    if (!isMounted) return;
    try {
      const client = requireSupabase();
      const [driversResult, routesResult, pricesResult, optionsResult] = await Promise.all([
        client
          .from("profiles")
          .select("id,name,boss_id")
          .eq("boss_id", context.userId)
          .order("name"),
        client.from("routes").select("id,name,base_price,path").order("name"),
        client.from("route_prices").select("owner_id,route_id,price").eq("owner_id", context.userId),
        client
          .from("price_options")
          .select("owner_id,name,extra_price")
          .eq("owner_id", context.userId)
          .order("name"),
      ]);
      for (const result of [driversResult, routesResult, pricesResult, optionsResult]) {
        if (result.error) throw result.error;
      }

      drivers = driversResult.data || [];
      routes = routesResult.data || [];
      routePrices = pricesResult.data || [];
      priceOptions = optionsResult.data || [];

      const driverIds = drivers.map((driver) => driver.id);
      if (driverIds.length) {
        const [locationsResult, ridesResult] = await Promise.all([
          client.from("locations").select("*").in("driver_id", driverIds),
          client
            .from("rides")
            .select("driver_id,route_id,status,driver_pay,cut_amount,completed_at")
            .in("driver_id", driverIds)
            .in("status", ["accepted", "picked_up", "completed"]),
        ]);
        if (locationsResult.error) throw locationsResult.error;
        if (ridesResult.error) throw ridesResult.error;
        locations = locationsResult.data || [];
        activeRides = ridesResult.data || [];
      } else {
        locations = [];
        activeRides = [];
      }

      renderCutForm(context.profile);
      renderRoutePrices();
      renderOptions();
      if (mapState) drawRoutes(mapState, routes);
      renderDrivers();
      renderEarnings();
      await context.refreshProfile();
      wallet.textContent = `${formatRand(context.profile.balance)} demo credits`;
      await loadTransactions();
      if (!notice.classList.contains("error")) showMessage(notice, "");
    } catch (error) {
      showMessage(notice, errorMessage(error), true);
    }
  }

  cutType.addEventListener("change", () => {
    updateCutField(container.querySelector("#boss-cut-value").value);
  });

  cutForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = cutForm.querySelector("button");
    button.disabled = true;
    try {
      const form = new FormData(cutForm);
      await callRpc("set_cut", {
        p_cut_type: form.get("cut_type"),
        p_cut_value: Number(form.get("cut_value")),
      });
      showMessage(notice, "Your cut has been saved. It will apply to rides accepted from now on.");
      cutInitialValue = "";
      await refresh();
    } catch (error) {
      showMessage(notice, errorMessage(error), true);
    } finally {
      button.disabled = false;
    }
  });

  container.querySelector("#boss-option-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector("button");
    const values = new FormData(form);
    button.disabled = true;
    try {
      await callRpc("add_price_option", {
        p_name: String(values.get("name")).trim(),
        p_extra_price: Number(values.get("extra_price")),
      });
      form.reset();
      optionSignature = "";
      await refresh();
      showMessage(notice, "Price option added for your drivers.");
    } catch (error) {
      showMessage(notice, errorMessage(error), true);
    } finally {
      button.disabled = false;
    }
  });

  container.querySelector("#boss-copy-code").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(context.profile.boss_code || "");
      showMessage(notice, "Boss code copied.");
    } catch {
      showMessage(notice, "Copy is unavailable in this browser. You can select and copy the code above.", true);
    }
  });

  const stopPolling = startPolling(refresh);
  void refresh();

  return () => {
    isMounted = false;
    stopPolling();
  };
}

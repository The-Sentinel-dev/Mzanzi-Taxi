import { mountClientScreen } from "./client.js";
import { mountDriverScreen } from "./driver.js";
import { mountBossScreen } from "./boss.js";
import {
  errorMessage,
  escapeHtml,
  formatRand,
  initializeSupabase,
  isSupabaseConfigured,
  requireSupabase,
  showMessage,
} from "./supabase.js";

const app = document.querySelector("#app");
let activeUserId = null;
let activeRole = null;
let stopRoleScreen = null;
let dashboardContext = null;
let sessionVersion = 0;

const roleNames = {
  client: "Client",
  driver: "Driver",
  taxi_boss: "Taxi boss",
};

function renderSignIn(message = "", isError = false) {
  if (stopRoleScreen) stopRoleScreen();
  stopRoleScreen = null;
  dashboardContext = null;
  activeUserId = null;
  activeRole = null;

  app.innerHTML = `
    <main class="page-shell">
      <section class="card auth-card">
        <p class="brand-name">Mzanzi Taxi Demo</p>
        <h1>Taxi trips, organised together.</h1>
        <p class="auth-intro">
          A simple demo for local taxi associations, drivers, taxi bosses, and passengers.
          All wallet balances are demo credits only. No real money is used.
        </p>
        <div id="auth-notice" class="notice" role="status" aria-live="polite"></div>
        <div class="auth-grid">
          <form id="sign-in-form" class="card">
            <h2>Sign in</h2>
            <label>Email
              <input name="email" type="email" autocomplete="email" required>
            </label>
            <label>Password
              <input name="password" type="password" autocomplete="current-password" required>
            </label>
            <button type="submit">Sign in</button>
          </form>

          <form id="sign-up-form" class="card">
            <h2>Create a demo account</h2>
            <label>Your name
              <input name="name" type="text" maxlength="100" autocomplete="name" required>
            </label>
            <label>Email
              <input name="email" type="email" autocomplete="email" required>
            </label>
            <label>Password
              <input name="password" type="password" minlength="6" autocomplete="new-password" required>
            </label>
            <label>Account type
              <select name="role" id="signup-role" required>
                <option value="client">Client / passenger</option>
                <option value="driver">Driver</option>
                <option value="taxi_boss">Taxi boss</option>
              </select>
            </label>
            <label id="boss-code-label" class="hidden">Taxi boss code (optional)
              <input name="boss_code" type="text" maxlength="6" autocomplete="off">
            </label>
            <button type="submit">Create account</button>
          </form>
        </div>
        <p class="footer-note">Demo only · South African Rand · No real payments</p>
      </section>
    </main>`;

  const notice = document.querySelector("#auth-notice");
  if (!isSupabaseConfigured) {
    showMessage(
      notice,
      "First add your Supabase project URL and anon key in js/config.js. The anon key is public; never use a service_role key here.",
      true,
    );
  } else {
    showMessage(notice, message, isError);
  }

  const roleSelect = document.querySelector("#signup-role");
  const bossCodeLabel = document.querySelector("#boss-code-label");
  roleSelect.addEventListener("change", () => {
    bossCodeLabel.classList.toggle("hidden", roleSelect.value !== "driver");
  });

  document.querySelector("#sign-in-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const button = form.querySelector("button");
    button.disabled = true;
    showMessage(notice, "Signing in…");

    try {
      const client = requireSupabase();
      const { error } = await client.auth.signInWithPassword({
        email: values.get("email"),
        password: values.get("password"),
      });
      if (error) throw error;
    } catch (error) {
      showMessage(notice, errorMessage(error), true);
    } finally {
      button.disabled = false;
    }
  });

  document.querySelector("#sign-up-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const button = form.querySelector("button");
    button.disabled = true;
    showMessage(notice, "Creating your account…");

    const role = values.get("role");
    const metadata = {
      name: String(values.get("name")).trim(),
      role,
    };
    if (role === "driver" && String(values.get("boss_code") || "").trim()) {
      metadata.boss_code = String(values.get("boss_code")).trim().toUpperCase();
    }

    try {
      const client = requireSupabase();
      const { data, error } = await client.auth.signUp({
        email: values.get("email"),
        password: values.get("password"),
        options: { data: metadata },
      });
      if (error) throw error;
      if (!data.session) {
        showMessage(
          notice,
          "Account created. If email confirmation is on, confirm your email before signing in.",
        );
      }
    } catch (error) {
      showMessage(notice, errorMessage(error), true);
    } finally {
      button.disabled = false;
    }
  });
}

function setWalletBalance(balance) {
  const wallet = document.querySelector("#wallet-balance");
  if (!wallet) return;
  wallet.textContent = `${formatRand(balance)} demo credits`;
}

function setDashboardMessage(message, isError = false) {
  showMessage(document.querySelector("#app-notice"), message, isError);
}

async function loadProfile(userId) {
  const client = requireSupabase();
  const { data, error } = await client
    .from("profiles")
    .select("*")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) {
    throw new Error("Your profile is still being set up. Try signing out and back in.");
  }
  return data;
}

async function renderSession(session) {
  const version = ++sessionVersion;
  if (!session?.user) {
    renderSignIn();
    return;
  }

  try {
    const profile = await loadProfile(session.user.id);
    if (version !== sessionVersion) return;

    if (activeUserId === session.user.id && activeRole === profile.role && dashboardContext) {
      dashboardContext.profile = profile;
      setWalletBalance(profile.balance);
      return;
    }

    if (stopRoleScreen) stopRoleScreen();
    activeUserId = session.user.id;
    activeRole = profile.role;

    app.innerHTML = `
      <div class="page-shell">
        <header class="topbar">
          <div class="brand">
            <span class="brand-name">Mzanzi Taxi Demo</span>
            <span class="brand-role">${escapeHtml(roleNames[profile.role] || profile.role)} · ${escapeHtml(profile.name)}</span>
          </div>
          <div class="topbar-actions">
            <span id="wallet-balance" class="wallet-pill" aria-live="polite"></span>
            <button id="logout-button" class="secondary logout-button" type="button">Log out</button>
          </div>
        </header>
        <div id="app-notice" class="notice" role="status" aria-live="polite"></div>
        <main id="role-screen"></main>
        <p class="footer-note">All balances are demo credits only · No real payments</p>
      </div>`;
    setWalletBalance(profile.balance);

    const context = {
      userId: session.user.id,
      profile,
      setWalletBalance,
      showAppMessage: setDashboardMessage,
      refreshProfile: async () => {
        const freshProfile = await loadProfile(session.user.id);
        context.profile = freshProfile;
        setWalletBalance(freshProfile.balance);
        return freshProfile;
      },
    };
    dashboardContext = context;

    document.querySelector("#logout-button").addEventListener("click", async () => {
      try {
        if (dashboardContext?.beforeLogout) await dashboardContext.beforeLogout();
        const { error } = await requireSupabase().auth.signOut();
        if (error) throw error;
      } catch (error) {
        setDashboardMessage(errorMessage(error), true);
      }
    });

    const screen = document.querySelector("#role-screen");
    if (profile.role === "client") {
      stopRoleScreen = mountClientScreen(screen, context);
    } else if (profile.role === "driver") {
      stopRoleScreen = mountDriverScreen(screen, context);
    } else if (profile.role === "taxi_boss") {
      stopRoleScreen = mountBossScreen(screen, context);
    } else {
      setDashboardMessage("This account has an unknown role. Contact the demo organiser.", true);
    }
  } catch (error) {
    if (version === sessionVersion) {
      renderSignIn(errorMessage(error), true);
    }
  }
}

function start() {
  renderSignIn();
  if (!isSupabaseConfigured) return;

  let client;
  try {
    client = initializeSupabase();
  } catch (error) {
    showMessage(document.querySelector("#auth-notice"), errorMessage(error), true);
    return;
  }
  client.auth.onAuthStateChange((_event, session) => {
    // Let Supabase finish its auth callback before making another request.
    window.setTimeout(() => void renderSession(session), 0);
  });
  client.auth.getSession().then(({ data, error }) => {
    if (error) {
      renderSignIn(errorMessage(error), true);
      return;
    }
    void renderSession(data.session);
  });
}

start();

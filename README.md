# Mzanzi Taxi Demo

A phone-friendly demonstration app for South African minibus taxi associations, taxi bosses, drivers, and passengers. It uses fixed routes and test wallets; it does not connect to real payments.

## What this demo uses

- Plain HTML, CSS, and JavaScript ES modules. There is no build step or framework.
- Supabase free-tier Postgres, Auth, row-level security, and SQL functions.
- Leaflet and OpenStreetMap tiles, with the required map attribution shown on the map.
- South African Rand amounts. Every wallet balance is labelled **demo credits**.

The sample route coordinates and prices are illustrative. Ask the taxi association for its real routes and agreed prices before presenting the demo as representative of local service.

## 1. Create a free Supabase project

1. Create an account at [supabase.com](https://supabase.com/) and create a project on the free plan.
2. Choose a database password and region, then wait for the project to finish setting up.
3. In the project dashboard, open **SQL Editor**, create a new query, paste in the full contents of `sql/schema.sql`, and run it. The script creates the tables, signup trigger, sample routes, role policies, and server-side functions.
4. Open **Authentication** settings and turn off **Confirm email** for this demo. The exact menu label can change; look under the email provider's sign-up settings. This lets test accounts sign in immediately.

## 2. Add the public project settings

In the Supabase dashboard, open **Project Settings → API** (or **API Keys**) and copy the project URL and the public `anon` key. Edit `js/config.js`:

```js
export const SUPABASE_URL = "https://your-project.supabase.co";
export const SUPABASE_ANON_KEY = "your-public-anon-key";
```

Keep the map center and seat limit in the same file. The default center is latitude `-22.35`, longitude `30.04`; the default seat limit is `4`. If you change `MAX_SEATS`, also change `public.max_taxi_seats()` in `sql/schema.sql` and run the matching database change.

The anon key is intended for browser apps; row-level security protects the data. **Never put a Supabase `service_role` key in this app or commit it to the repository.** Do not put passwords or other secrets in `js/config.js`.

## 3. Run it locally

From the repository folder, run:

```sh
python3 -m http.server 8000
```

This starts Python's small static web server on port 8000. It serves the HTML, CSS, and JavaScript files from the current folder; it does not build the app or run backend code. In your browser, open <http://localhost:8000>. Stop the server with `Ctrl+C`.

Browsers need a secure context for location access. `localhost` is treated as secure for local testing; a deployed site must use **HTTPS**.

## 4. Deploy for free

### GitHub Pages

1. Push the repository to GitHub.
2. In the repository, open **Settings → Pages**.
3. Deploy from the `main` branch and the repository root.
4. Open the published HTTPS address. If available, enable **Enforce HTTPS**.

### Netlify

1. Sign in to Netlify and choose **Add new site**.
2. Import the Git repository, or use Netlify's manual deploy to upload the project folder.
3. Leave the build command empty and set the publish directory to the project root.
4. Open the HTTPS site address Netlify provides.

Location permission is needed by clients and drivers, so test the deployed app at its HTTPS address and allow location access in the browser.

## 5. End-to-end demo test

Use three different email addresses. For a useful payout example, set the boss cut to `10%`, give a route a price such as `R20`, and add an extra such as `Luggage` for `R5`.

1. Sign up as a **taxi boss**. Note the generated six-character boss code. Set a route price, add the `Luggage` option, and set a cut.
2. Log out. Sign up as a **driver**, enter the boss code, then log out. The driver now uses the boss's route prices and cut.
3. Sign up as a **client** and use **Add R100 demo credits**. Choose a route and any extra configured by the boss, then request a ride.
4. Log out and sign in as the driver. Allow location access, go online, find the request, and accept it. The fare is locked using the boss's current price and extra. Multiple requests can be accepted up to the four-seat limit.
5. Mark the passenger **Picked up**, then **Finished**. The client is debited automatically; the driver receives the fare after the boss cut; the boss receives the cut. No real money is charged.
6. Sign back in to each account and check the wallet balances and transaction histories. A `10%` cut on a `R25` fare means `R2.50` to the boss and `R22.50` to the driver.

If a selected extra is not configured for the taxi group whose driver accepts the request, the driver cannot accept that request with that extra. Configure matching option names and prices before testing extras.

## Location and privacy behavior

- A client gets one balanced-accuracy location fix when the map opens. The app does not save it unless they request a ride. Only during an active, not-yet-picked-up ride does the app watch for movement and update that ride's pickup after more than 30 metres.
- Driver location tracking starts only after the driver goes online. It uses high accuracy, keeps the screen awake where supported, and uploads after movement of more than 15 metres or 30 seconds. Only the latest position per driver is kept. Going offline stops tracking; a position older than 60 seconds is treated as offline.
- If the network drops while a driver is online, the page keeps the latest position in memory and tries to send it when the connection returns.
- Taxi bosses are not tracked. Their map and driver records are limited to their own linked drivers.
- The app polls Supabase every four seconds. The shared polling helper is the place to replace with Supabase Realtime later if needed.

The app must be served over HTTP or HTTPS; opening `index.html` directly as a `file://` URL is not supported. OpenStreetMap tile availability is subject to the public tile service's usage policy.

## Demo limitations

This is a static front end backed by Supabase, not a production dispatch or payment system. Balances are test credits only. There are no payment gateways, push notifications, native apps, ratings, or admin panel.
# Data sources and licenses

Every outside source the app uses, what its terms allow, and what we must
credit. The app shows the credit text in the map's ⓘ attribution box.

## Map imagery (Milestone 1)

### USGS The National Map: `USGSImageryOnly` (Satellite) and `USGSTopo` (Topo)
- **Who:** U.S. Geological Survey, National Geospatial Program. The imagery
  comes largely from USDA NAIP aerial photography.
- **License:** public domain (U.S. government work). No permission is needed
  to use, cache or redistribute the tiles.
- **Credit:** USGS asks for "USGS The National Map", which the app shows.
- **How we use it:** our server proxies the tiles and caches each one on disk
  (`/api/tiles/...`), so USGS is asked for each tile only once. Phones can download a
  property's tiles for offline use from our server (Edit property > Download
  for offline).
- **Limits:** imagery is roughly 0.6–1 m per pixel (NAIP). The map uses real
  tiles up to zoom 16 and enlarges them beyond that, so it is softer than
  commercial imagery when zoomed all the way in. Imagery is typically 1–3
  years old.
- **Endpoints:** `https://basemap.nationalmap.gov/arcgis/rest/services/{USGSImageryOnly|USGSTopo}/MapServer/tile/{z}/{y}/{x}`

### OpenTopoMap ("Topo 2", online only)
- **License:** map data © OpenStreetMap contributors (ODbL); map style ©
  OpenTopoMap (CC-BY-SA). SRTM elevation data.
- **Credit:** "Map data © OpenStreetMap contributors, SRTM | Style ©
  OpenTopoMap (CC-BY-SA)", shown in the app.
- **Restriction:** OpenTopoMap is run by volunteers, and its tile policy asks
  apps not to bulk-download tiles. So the app loads it straight from their
  servers as you browse, and it is **excluded** from the server cache and from
  offline downloads.

## Overlays (switch on/off under Map layers)

### Property lines: Oklahoma statewide parcels (OKMAPS)
- **Who:** Oklahoma Office of Geographic Information (OGI). Parcel shapes come
  from each County Assessor's tax roll, compiled by Property Records
  Preservation, LLC. Layer `ogi_wms:current_statewide_parcels`, snapshot dated
  2026-10-03.
- **Terms (from the layer's metadata):** "distributed by OGI free to the public
  at large for view only access", "for viewing only or through the OGC WMS web
  service", "not available for download". It is "not intended or suitable for
  settling boundary disputes" and comes with no warranty.
- **How we use it:** only as a live view through their WMS service, exactly as
  offered. Our server passes the images through **without saving them** (the
  service doesn't send the CORS header browsers need, so the browser can't load
  it directly). It is **online only**: never cached on the server and never
  included in offline downloads. Shown only at zoom 13+, so we don't ask their
  server for statewide images.
- **Credit:** "Parcels: OKMAPS (OK OGI / Property Records Preservation), not a
  survey", plus a not-a-survey warning in the Layers panel.
- **Accuracy:** tax parcel lines are approximate, often off by tens of feet, and
  only as current as each county's last submission. Confirm boundaries and
  permission with the landowner.

### Section lines: BLM Public Land Survey System (PLSS)
- **Who:** Bureau of Land Management, CadNSDI national PLSS dataset
  (`Cadastral/BLM_Natl_PLSS_CadNSDI` map service).
- **License:** U.S. government data, public domain. Caching is fine, so the
  server keeps these tiles on disk and phones include them in offline downloads.
- **Credit:** "Section lines: BLM PLSS CadNSDI".

### Not used, on purpose
- **Google Maps and Esri World Imagery:** their terms forbid caching or using
  their tiles in a third-party app like this one.

## Weather (Milestone 2)

### Open-Meteo
- **Used for:** the hunt log's "Fill from weather" button and the duck,
  deer and fish forecasts (all three are scored from the same download). Recent and upcoming dates use `api.open-meteo.com`; dates more
  than 60 days back use the historical `archive-api.open-meteo.com`.
- **Terms:** free for non-commercial use, no API key or account. The limit is
  10,000 calls a day. The forecast worker makes 2 calls per property every 3
  hours (the property, then all freeze check-in spots in one call): 16 a day
  per property. Weather lookups for logs fetch one day of hourly data and keep
  it in memory, so a season of logging uses a few hundred at most.
- **License:** data is CC BY 4.0. **Credit:** "Weather data by Open-Meteo.com",
  shown under the weather fields after a lookup.
- Only the coordinates and date are sent: no names or account details.

## Deer and fish facts (Milestone 7)

- **Rut dates:** the Oklahoma Department of Wildlife Conservation's rut
  reports say the statewide rut "usually occurs during the second week of
  November", with peak breeding around Nov 15 from fawn birth dates (for
  example [Rut Report 2020](https://www.wildlifedepartment.com/outdoor-news/rut-report-2020)
  and the [2025 report](https://wildlifedepartment.com/outdoor-news/rut-report-2025-deer-remain-active-gun-season-arrives)).
  Used as plain dates in the settings; nothing is downloaded.
- **Deer legal hours:** half an hour before sunrise to half an hour after
  sunset ([ODWC big game regulations](https://wildlifedepartment.com/hunting/regs/big-game-regulations)).
  Shown as an estimate; check the current year's regulations.
- **Sun and moon times:** calculated on the server with the `suncalc`
  library (BSD-2-Clause); no outside service.

## Coming in later milestones

| Source | Used for | Terms |
|---|---|---|
| **National Weather Service API** (optional backup) | forecasts | Public domain. Requires a descriptive `User-Agent` header. US only. |
| **eBird API** (optional, will ask first) | recent waterfowl sightings | Needs a free API key and has its own terms of use. Not added without your OK. |

## Phone alerts (Milestone 5)

### Web Push (Apple and Google push services)

Alerts go from our server to each phone through the push service its browser
uses: Apple's for iPhones, Google's (Firebase Cloud Messaging) for Chrome on
Android. This is the web standard way to notify; there is **no account, API
key or cost**. The server makes its own key pair (VAPID) on first run and
keeps it in the database.

- What they see: the phone's push address, when we send, and the size of the
  message. The message itself is **encrypted** for that phone (RFC 8291), so
  they can't read the forecast text.
- What we send as the contact (VAPID "subject"): `PUSH_CONTACT` in `.env`, or
  a neutral `mailto:ok-hunt@example.com` if empty.
- Each person turns alerts on per phone, and can turn them off any time in the
  app or the phone's settings.

## Software libraries
suncalc (BSD-2-Clause) calculates sunrise, sunset and moon phase on the
server itself, with no API.
web-push (MPL-2.0; used unchanged as a library) encrypts and signs phone
alerts.
MapLibre GL JS (BSD-3-Clause), React (MIT), Fastify (MIT), postgres.js
(Unlicense), Zod (MIT), PostGIS (GPL-2.0, runs as a separate database server,
so it does not affect this app's code).

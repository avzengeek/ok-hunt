-- Milestone 3: duck forecast.

-- Freeze check-in locations: give existing properties the Central Flyway
-- defaults (same list as DEFAULT_NORTH_LOCATIONS in
-- packages/shared/src/predictor/config.ts). From now on an empty list really
-- means "don't check up north".
UPDATE properties SET north_locations = '[{"name": "Cheyenne Bottoms, KS", "lat": 38.47, "lon": -98.66}, {"name": "Rainwater Basin, NE", "lat": 40.55, "lon": -98.1}, {"name": "Central South Dakota", "lat": 44.37, "lon": -100.35}, {"name": "Devils Lake, ND", "lat": 48.11, "lon": -98.87}]'::jsonb
WHERE north_locations = '[]'::jsonb;

-- Faster "latest prediction for this property" (the table already has an index
-- on (property_id, generated_at); snapshots get one for cleanup by age).
CREATE INDEX forecast_snapshots_age_idx ON forecast_snapshots (fetched_at);

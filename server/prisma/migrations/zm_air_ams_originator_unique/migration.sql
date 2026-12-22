-- An Air AMS originator is the Type-B address CBP assigns to one client:
-- two organizations must never share one (docs/specs/air-ams-native.md).
CREATE UNIQUE INDEX "org_cbp_configs_air_ams_originator_key" ON "org_cbp_configs"("air_ams_originator");

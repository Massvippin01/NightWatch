-- Nightwatch Read-Only User for Fast Brake SQL queries
DO $$
BEGIN
   IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'nightwatch_readonly') THEN
      CREATE ROLE nightwatch_readonly WITH LOGIN PASSWORD 'nightwatch_readonly_secure_pass';
   END IF;
END
$$;

GRANT CONNECT ON DATABASE flagsmith TO nightwatch_readonly;
GRANT USAGE ON SCHEMA public TO nightwatch_readonly;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO nightwatch_readonly;

-- In case table already exists
DO $$
BEGIN
   IF EXISTS (SELECT FROM pg_tables WHERE schemaname = 'public' AND tablename = 'experimentation_sdkexperimentationevent') THEN
      GRANT SELECT ON TABLE experimentation_sdkexperimentationevent TO nightwatch_readonly;
   END IF;
END
$$;

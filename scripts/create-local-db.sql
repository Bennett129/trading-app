-- One-time setup for a locally installed PostgreSQL (e.g. the Windows installer's v18).
-- Creates the dev role and database that .env.example points at. Run as the postgres superuser:
--
--   psql -U postgres -h localhost -f scripts/create-local-db.sql
--
-- These are local development credentials only; never reuse them anywhere else.
CREATE ROLE trading WITH LOGIN PASSWORD 'trading';
CREATE DATABASE trading OWNER trading;
-- Optional: a separate database for the API's integration tests (TEST_DATABASE_URL).
CREATE DATABASE trading_test OWNER trading;

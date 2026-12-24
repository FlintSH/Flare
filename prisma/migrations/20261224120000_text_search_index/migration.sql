-- Finds text in names and pictures without reading every file. Search gives the
-- same results without the indexes, so nothing here may stop an upgrade: not a
-- server without pg_trgm, nor one that doesn't allow it. The build stops uploads
-- and another starting container, which waits 10 seconds at most. A larger
-- library would take longer, and gets the commands in the handbook instead
-- (docs/site/hosting/maintenance.md, Text search index).
DO $$
BEGIN
  IF pg_table_size('"File"') < 8 * 1024 * 1024 THEN
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
    CREATE INDEX IF NOT EXISTS "File_name_trgm_idx"
      ON "File" USING gin (lower("name") gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS "File_ocrText_trgm_idx"
      ON "File" USING gin (lower("ocrText") gin_trgm_ops);
    -- Without these numbers PostgreSQL uses the index where it is slower.
    ANALYZE "File";
  END IF;
EXCEPTION WHEN query_canceled OR OTHERS THEN
  RAISE NOTICE 'Search stays without its text index: %', SQLERRM;
END $$;

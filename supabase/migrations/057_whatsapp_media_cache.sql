-- Upload-once cache of WhatsApp media ids.
--
-- Template headers and media messages used to go out as a public link
-- that Meta downloads from our server for every single message; on busy
-- sends some downloads time out (error 131053). Each file is now uploaded
-- to Meta once per sending number and reused by id for 25 days (Meta
-- keeps uploaded media for 30). Written and read by the server only.

CREATE TABLE IF NOT EXISTS whatsapp_media_cache (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_number_id text NOT NULL,
  source_url      text NOT NULL,
  media_id        text NOT NULL,
  mime_type       text,
  bytes           bigint,
  uploaded_at     timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  UNIQUE (phone_number_id, source_url)
);

ALTER TABLE whatsapp_media_cache ENABLE ROW LEVEL SECURITY;
-- No policies: only the service role (server) touches this table.
REVOKE ALL ON whatsapp_media_cache FROM anon, authenticated;

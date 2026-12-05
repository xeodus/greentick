CREATE TABLE IF NOT EXISTS democall_markets (
  rule text PRIMARY KEY,
  market text UNIQUE NOT NULL,
  head text,
  cursor_sig text,
  target_sig text,
  target_slot bigint,
  completed_slot bigint,
  revision bigint NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS democall_trades (
  rule text NOT NULL REFERENCES democall_markets(rule),
  signature text NOT NULL,
  ordinal integer NOT NULL,
  slot bigint NOT NULL,
  trader text NOT NULL,
  volume numeric(24,0) NOT NULL CHECK(volume >= 0),
  fees numeric(24,0) NOT NULL CHECK(fees >= 0),
  PRIMARY KEY (rule,signature,ordinal)
);
CREATE INDEX IF NOT EXISTS democall_trade_participants ON democall_trades(rule,trader);

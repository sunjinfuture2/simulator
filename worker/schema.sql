-- D1 데이터베이스 aidc-simulator-prices 의 테이블 (2026-12-04 기준 실제 스키마)
-- 새 데이터베이스에 적용: npx wrangler d1 execute aidc-simulator-prices --remote --file=schema.sql

-- 모델별(h100, h200, a100, b200, b300) 일별 임대단가. usd_cents = 달러 × 100.
CREATE TABLE IF NOT EXISTS rental_prices (
  model TEXT NOT NULL,
  price_date TEXT NOT NULL,
  usd_cents INTEGER NOT NULL CHECK (usd_cents > 0),
  PRIMARY KEY (model, price_date)
) WITHOUT ROWID;

-- 초기 버전에서 쓰던 B300 전용 표. 현재 Worker 코드는 사용하지 않지만 데이터베이스에는 남아 있다.
CREATE TABLE IF NOT EXISTS b300_neo (
  price_date TEXT PRIMARY KEY NOT NULL,
  usd_cents INTEGER NOT NULL CHECK (usd_cents >= 0)
);

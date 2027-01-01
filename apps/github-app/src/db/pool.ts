import { Pool } from 'pg';

export function createDbPool(connectionString: string, max: number = 20): Pool {
  return new Pool({
    connectionString,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
}

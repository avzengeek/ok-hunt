// Database connection. We use the `postgres` library and write plain SQL with
// tagged templates: sql`SELECT * FROM pins WHERE id = ${id}`.
// Values inside ${...} are sent as parameters, never pasted into the SQL text,
// so this is safe from SQL injection.
import postgres from 'postgres';

export type Sql = postgres.Sql;

export function connect(url: string): Sql {
  return postgres(url, {
    // Turn off the "NOTICE" messages Postgres prints for things like
    // "extension already exists".
    onnotice: () => {},
  });
}

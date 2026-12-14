import { Client } from "pg";

export interface ConnectOptions {
  /**
   * Make every transaction on this connection read-only at the Postgres
   * level. Used for the source database (which is usually production): the
   * guarantee that pgcloak never writes to it then comes from the server,
   * not just from this code being careful.
   */
  readOnly?: boolean;
}

export async function connect(connectionString: string, options: ConnectOptions = {}): Promise<Client> {
  const client = new Client({ connectionString });
  await client.connect();
  if (options.readOnly) {
    try {
      await client.query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY");
    } catch (err) {
      await client.end();
      throw err;
    }
  }
  return client;
}

import type { Tx } from './db'
import { splitSnapshots } from './brandStore'

// Append changes here. Each installation applies outstanding migrations under a single transaction lock.
const migrations = [
  `
 CREATE TABLE IF NOT EXISTS people(id text PRIMARY KEY,name text NOT NULL,email text UNIQUE NOT NULL,password text NOT NULL);
 CREATE TABLE IF NOT EXISTS credentials(digest text PRIMARY KEY, person text REFERENCES people(id),agent text UNIQUE,name text NOT NULL,expires timestamptz NOT NULL);
 CREATE TABLE IF NOT EXISTS brands(id text PRIMARY KEY,state jsonb NOT NULL);
 CREATE TABLE IF NOT EXISTS access(person text REFERENCES people(id),brand text REFERENCES brands(id),role text NOT NULL,PRIMARY KEY(person,brand));
 CREATE TABLE IF NOT EXISTS grants(agent text REFERENCES credentials(agent) ON DELETE CASCADE,brand text REFERENCES brands(id),PRIMARY KEY(agent,brand));
 CREATE TABLE IF NOT EXISTS receipts(brand text REFERENCES brands(id),actor text,request text,input text NOT NULL,body jsonb NOT NULL,PRIMARY KEY(brand,actor,request));
 CREATE TABLE IF NOT EXISTS invitations(digest text PRIMARY KEY,brand text REFERENCES brands(id),role text NOT NULL,expires timestamptz NOT NULL);
 `,
  `ALTER TABLE grants ADD COLUMN last_success timestamptz;`,
  `ALTER TABLE people ALTER COLUMN password DROP NOT NULL, ALTER COLUMN email DROP NOT NULL;
 CREATE TABLE login_codes(email text primary key, digest text not null, expires timestamptz not null, attempts integer not null default 0, sent_at timestamptz not null default now());
 CREATE TABLE identities(provider text not null,subject text not null,person text not null references people(id) on delete cascade,primary key(provider,subject),unique(person,provider));
 CREATE TABLE signins(state text primary key, provider text not null, browser text not null, verifier text not null, nonce text not null, intent jsonb not null,expires timestamptz not null);
 CREATE INDEX signins_expiry ON signins (expires);`,
  async (tx: Tx) => {
    await tx.unsafe(`CREATE TABLE brand_totals(
    brand text primary key references brands(id) on delete cascade,
    version bigint not null, entries bigint not null check(entries>=0),
    work bigint not null check(work>=0), events bigint not null check(events>=0)
  );
  CREATE TABLE brand_items(
    brand text not null references brands(id) on delete cascade,
    kind text not null check(kind in ('entries','work','events')),
    id text not null, position bigint generated always as identity,
    body json not null,
    goal boolean not null, dependent boolean not null,
    primary key(brand,kind,id)
  );
  CREATE INDEX brand_items_order ON brand_items(brand,kind,position);
  CREATE INDEX brand_goals ON brand_items(brand,dependent) WHERE kind='entries' AND goal;
  -- Portable archives allow much longer source and external IDs than new observations.
  CREATE INDEX brand_signals ON brand_items(brand, hashtext(body->>'source'), hashtext(coalesce(body->'signal'->>'externalId','')))
    WHERE kind='entries' AND body->'signal' is not null;
  CREATE INDEX brand_open_work ON brand_items(brand,position)
    WHERE kind='work' AND body->>'status' not in ('completed','cancelled');
  CREATE INDEX brand_children ON brand_items(brand, (body->>'parentId')) WHERE kind='work';
  DO $compression$ BEGIN
    IF current_setting('server_version_num')::int >= 140000 THEN
      BEGIN
        ALTER TABLE brands ALTER COLUMN state SET COMPRESSION lz4;
        ALTER TABLE brand_items ALTER COLUMN body SET COMPRESSION lz4;
      EXCEPTION WHEN feature_not_supported OR invalid_parameter_value THEN
        -- Some PostgreSQL distributions omit LZ4. Keep their default compression.
        NULL;
      END;
    END IF;
  END $compression$;`)
    await splitSnapshots(tx)
  },
  `ALTER TABLE credentials ADD COLUMN paused boolean NOT NULL DEFAULT false,
     ADD COLUMN safety_version integer NOT NULL DEFAULT 0,
     ADD COLUMN book_only boolean NOT NULL DEFAULT false,
     ADD COLUMN handoff_blocked boolean NOT NULL DEFAULT false;
     CREATE TABLE agent_usage(bucket text PRIMARY KEY, units bigint NOT NULL, expires timestamptz NOT NULL);
     CREATE INDEX agent_usage_expiry ON agent_usage(expires);
     CREATE TABLE agent_pending(effect text PRIMARY KEY, review text NOT NULL, version integer NOT NULL, expires timestamptz NOT NULL);
     CREATE INDEX agent_pending_expiry ON agent_pending(expires);`,
]

export async function migrate(tx: Tx) {
  await tx`select pg_advisory_xact_lock(8731942)`
  await tx`create table if not exists schema_migrations(version integer primary key, applied_at timestamptz default now())`
  const [{ version }] = await tx`select coalesce(max(version),0) as version from schema_migrations`
  if (version > migrations.length) throw new Error('Database requires a newer Brain release')
  for (let i = version; i < migrations.length; i++) {
    const step = migrations[i]
    if (typeof step === 'string') await tx.unsafe(step)
    else await step(tx)
    await tx`insert into schema_migrations(version) values(${i + 1})`
  }
}

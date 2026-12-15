const axios = require('axios');

/**
 * Minimal Upstash Redis client over its REST API (no extra dependency; axios is
 * already used for FastSpring). Each command is one POST with the whole command
 * as a JSON array, e.g. ["SET","key","value","NX","EX",60].
 *
 * Env (both required, see .env.example):
 *   UPSTASH_REDIS_REST_URL    https://<name>.upstash.io
 *   UPSTASH_REDIS_REST_TOKEN  the database's REST token (a secret)
 *
 * Values are stored as JSON strings.
 */

let http;
function client() {
  if (!http) {
    http = axios.create({
      baseURL: process.env.UPSTASH_REDIS_REST_URL,
      headers: { Authorization: `Bearer ${process.env.UPSTASH_REDIS_REST_TOKEN}` },
      timeout: 5000,
    });
  }
  return http;
}

async function command(args) {
  const { data } = await client().post('/', args);
  if (data && data.error) throw new Error(`Redis error: ${data.error}`);
  return data ? data.result : null;
}

/** Returns the parsed value, or null if the key doesn't exist. */
async function get(key) {
  const raw = await command(['GET', key]);
  return raw === null || raw === undefined ? null : JSON.parse(raw);
}

/** Stores a value as JSON. Optional `ex` = expiry in seconds. */
async function set(key, value, { ex } = {}) {
  const args = ['SET', key, JSON.stringify(value)];
  if (ex) args.push('EX', ex);
  await command(args);
}

/**
 * Sets the key only if it doesn't exist yet. Returns true if this call created
 * it, false if it was already there. Atomic, so it works as a "first one wins"
 * claim even if two requests arrive together.
 */
async function setIfAbsent(key, value, { ex } = {}) {
  const args = ['SET', key, JSON.stringify(value), 'NX'];
  if (ex) args.push('EX', ex);
  return (await command(args)) === 'OK';
}

async function del(key) {
  await command(['DEL', key]);
}

module.exports = { get, set, setIfAbsent, del };

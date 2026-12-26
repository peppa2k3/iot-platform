// Executed by the official Mongo image only for a fresh data volume.
// The root account is reserved for DB maintenance, not the API.
const password = process.env.MONGO_APP_PASSWORD;
const rootPassword = process.env.MONGO_INITDB_ROOT_PASSWORD;
if (typeof password !== 'string' || password.length < 12 || password === rootPassword) {
  throw new Error('Set a distinct MONGO_APP_PASSWORD of at least 12 characters');
}
db.getSiblingDB('iot').createUser({
  user: 'iot_app',
  pwd: password,
  roles: [{ role: 'readWrite', db: 'iot' }],
});

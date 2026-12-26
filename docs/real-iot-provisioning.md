# Real IoT staging: host administrator provisioning

This is separate from the existing demo. Run only the reviewed, pinned release of
`scripts/provision_real_iot.py` as the VPS administrator. Do not use the restricted CI user or
give it Docker/sudo access. Never run an unreviewed moving branch as root.

1. Confirm the approved real-stack policy and capacity separately. This script checks that
   TCP 8883 is available (unless the exact real broker already owns it), but does not reserve
   resources or approve a deployment.
2. Prepare a unique 64-character lowercase hexadecimal password in your password manager for
   user `iot-admin`; do not paste it into chat, a command argument, Git, or a shell history.
3. From the pinned checkout:
   ```sh
   sudo /usr/bin/python3 -I -B scripts/provision_real_iot.py init
   sudo /usr/bin/python3 -I -B scripts/provision_real_iot.py init --apply
   ```
   The first command is read-only. The second prompts for the administrator password on a TTY
   without echo, creates independent random Mongo root/app, MQTT, and JWT secrets, then generates
   a private CA and a broker certificate valid for `iot.techreview.io.vn`. It never displays
   generated secrets. Re-running preserves existing materials; partial/mismatched material is
   refused or safely resumed. The helper does not change DNS, firewall, Traefik, policy, volumes,
   or any deployed workload.
4. Only once the separately approved real broker deployment has passed health and identity checks:
   ```sh
   sudo /usr/bin/python3 -I -B scripts/provision_real_iot.py add-device esp32-01
   sudo /usr/bin/python3 -I -B scripts/provision_real_iot.py add-device esp32-01 --apply
   sudo /usr/bin/python3 -I -B scripts/provision_real_iot.py export-ca > "$HOME/iot-ca.crt"
   ```
   Use a distinct strong random device password from your password manager (12–128 printable ASCII,
   no colon or surrounding whitespace; 64 hex characters recommended). Keep it for the firmware
   configuration. The CA certificate is public; copy only this PEM certificate to the device.
   A successful enrollment adds the hashed credential atomically and signals only the verified
   real broker to reload, without restarting it. Reuse of a device ID is refused and at most 16
   device accounts may exist. External clients use their enrolled username as MQTT client identity.

5. For a compromised credential, after administrator approval:
   ```sh
   sudo /usr/bin/python3 -I -B scripts/provision_real_iot.py revoke-device esp32-01
   sudo /usr/bin/python3 -I -B scripts/provision_real_iot.py revoke-device esp32-01 --apply
   ```
   This removes only the specified device credential atomically. Existing authenticated sessions
   may continue until disconnect, so it is not immediate revocation. When all devices can safely
   disconnect/fail OFF during an approved maintenance window, explicitly request a restart of
   **only** the verified real IoT broker:
   ```sh
   sudo /usr/bin/python3 -I -B scripts/provision_real_iot.py revoke-device esp32-01 --disconnect-all
   sudo /usr/bin/python3 -I -B scripts/provision_real_iot.py revoke-device esp32-01 --apply --disconnect-all
   ```
   Verify broker health and device state before trusting control again. The second command may be
   used even if that credential was previously removed. Do not overwrite the complete password
   file or restart unrelated workloads.


## Credential storage and recovery

Root-only host files live under `/etc/infra-control-v2/iot-real`, independent of the demo. Keep
`runtime.env` and its digest root-owned and mode 0600. Never display their content. The Mongo root
credential is solely for DB administration; the API uses the separate `iot_app` credential.
Broker config and ACL are immutable reviewed files; the password file and server key are owned by
UID/GID 1883, mode 0600. The CA private signing key is root-only, mode 0600, and must never be
mounted into the broker, copied to a device, or exposed in CI.

Back up the entire private enrollment directory (including the CA private key and runtime digest),
along with a consistent verified Mongo backup and MQTT data snapshot, in encrypted administrator
storage. Keep access restricted and verify restore in isolation. Take database/volume snapshots
using a documented maintenance-consistent procedure; do not copy a live Mongo data volume as if
it were a valid backup. Recovery requires restoring the matching runtime, CA, broker cert/key,
password hashes, and persistent data together, preserving ownership and file modes. Do not drop a
volume, reinitialize the database, regenerate the CA, or replace the password file to fix a failed
deployment. A changed CA requires re-enrolling trust on every device.

If the broker certificate is near expiry or the TLS name changes, plan a separate certificate
renewal using the original secure CA, validate the new cert/key, and arrange a controlled broker
reload or restart. The provisioning helper intentionally does not rotate existing certificates or
passwords on its own.

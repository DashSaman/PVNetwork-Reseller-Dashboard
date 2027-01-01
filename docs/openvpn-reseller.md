# Selling OpenVPN and V2Ray from PVNetwork

[راهنمای فارسی](openvpn-reseller.fa.md) · [Project overview](../README.md)

## Install the dashboard

Use a fresh Ubuntu or Debian host. Point your dashboard domain to this host, make ports 80 and 443 available to Apache and allow at least 4 GiB of free disk space to start the build. Internet access is required for GitHub, system packages, Docker images and build dependencies. You do not need Codex, ChatGPT or an OpenAI API key.

In a root Bash shell (use `sudo -i` if needed), run

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/DashSaman/PVNetwork-Reseller-Dashboard/main/install.sh)
```

1. At **Panel domain**, enter a domain such as `panel.example.com` without the scheme or a path.
2. At **Admin username**, choose the login name. Wait for the installer to print the HTTPS URL and initial credentials. On a new installation, the credentials are also in `/opt/pv-reseller/INITIAL_CREDENTIALS.txt`.
3. Sign in, change the initial password and enable two-factor authentication. If a dashboard is already installed, the GitHub command follows the update path. Verify the backup and allow for a short restart.
4. Connect the existing services below. This installer sets up only the reseller dashboard. It does not provision VPN servers.

An optional portable source installer can be generated from a checkout using `python3 scripts/package-one-line.py PVNetwork-Install.sh`. Transfer the file to a fresh host, check it with `bash ./PVNetwork-Install.sh --check` and install with `sudo bash ./PVNetwork-Install.sh`. The portable installer refuses to replace an existing installation.

## Connect the services

**3x-ui (Sanaei).** In **Settings and panels**, add a panel. Enter its full administration URL, admin username and either its API token or password. Test the connection, save it and assign the appropriate inbounds under **Resellers**.

**OV-PvNetwork.** This integration targets the OV-PvNetwork API tested with version 1.0.72. A standard OpenVPN daemon alone does not provide this API.

1. Open **Resellers → OpenVPN**. Enter the public HTTPS origin of the OV panel, for example `https://vpn.example.com`. Omit the login path. The subscription URL must use the same origin. Use a valid TLS certificate.
2. Enter the OV server's existing `MIRZA_API_KEY` from its service configuration into the password field. Only the administrator should handle this key. Do not paste it into chat, documentation, command arguments or Git. This key is separate from both a Telegram bot token and a reseller's sales token.
3. Select **Test connection and save**. The dashboard reads active nodes. On subsequent refreshes, leave the key blank to keep it. After restoring on a different installation, re-enter the key to authorize that installation.
## Choose nodes per reseller

1. Close the connection dialog. On **Resellers**, use the pencil beside a reseller or select **New reseller**.
2. Under **Allowed OpenVPN nodes** above the inbound list, select each permitted node. Leave the 3x-ui inbounds empty when creating an OpenVPN-only reseller.
3. Save the form. The OpenVPN badge beside the reseller name shows the number of permitted nodes. Reopen **My users** in the reseller dashboard to see the new access.

![Reseller form with two OpenVPN nodes and one separate 3x-ui inbound](screenshots/ov-inline.png)

New and existing resellers get no automatic grant. Removing a grant blocks downloads and schedules the affected accounts for suspension. Regranting access requires reviewing and manually re-enabling those accounts.

The **OpenVPN** connection dialog can still edit the same permissions via **Save access**. The example below grants only **Test A** to the synthetic reseller **two**.

![Administrator selecting one permitted OpenVPN node](screenshots/ov-admin.png)

## Deliver a profile

Under **My users**, select **New user** for V2Ray. The links dialog offers a text file of direct connection links. For OpenVPN, choose **OpenVPN**, enter a unique label, traffic quota and number of days, then select a location. If the administrator enabled multi-location access, all permitted nodes start selected. Uncheck any you don't want. Click **Create OpenVPN subscription**. Download one private **.ovpn** profile per location or choose **Download all (ZIP)**. Extract the archive and import each profile separately. Only share them with the subscriber.

If the response is pending, use **Check again** on the same row. The same request ID is reused. The screenshot shows a new 2 GB form above an existing 5 GB test account.

![Reseller creation form and profile download on mobile](screenshots/ov-seller.png)

## Shared traffic and limits

With actual-usage billing, 1 GiB used on 3x-ui plus 3 GiB on OpenVPN leaves 6 GiB from a 10 GiB pool. In allocation mode the package size is reserved at creation. Downloading the same profile again does not make a new sale. Metering is periodic and may lag the remote server. A top-up only restores eligible accounts held because the shared balance ran out. Manual pauses, expired accounts and individual limits remain in effect.

## Pausing and removing an account

Disable pauses all profiles together and leaves the allocation in place. Enable resumes an eligible subscription. To remove it permanently, select Delete and confirm the account name. The dashboard disables the account first and waits several minutes for delayed traffic reports. A changed counter restarts that wait. Settlement requires confirmation that the OV account is gone.

Four profiles share one quota and expiry. If 3 GiB of a 10 GiB package was used, allocation billing releases 7 GiB once. Under actual-usage billing those 7 GiB were never charged. Only the 3 GiB used stays in the ledger.

Each account allows one concurrent connection. The OV expiry date includes the day of creation and uses UTC. Existing OV accounts are not imported. Avoid renaming, deleting or resetting dashboard-managed accounts directly on the OV server. If the counter moves backwards, the dashboard retains previously observed consumption for review.

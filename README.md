# Peer Bridge

Work in the Orca on your other computer from this one, through an SSH host both computers
can already log in to. No VPN client, nothing to install on either computer or on the
SSH host: Peer Bridge runs the `ssh` that ships with macOS and Linux in an Orca terminal and
keeps it connected. (Windows needs a POSIX `sh`, such as Git Bash or WSL, as the terminal shell.)

Typical use: a work laptop that may not run VPN software and a private laptop. Each one keeps
its own repositories, worktrees and agents; the other one connects to it as a remote Orca.

```
 computer A                    SSH host                     computer B
 Orca :6768  ──ssh -R──▶  127.0.0.1:17123  ◀──ssh -L──  127.0.0.1:17123 → A's Orca
 127.0.0.1:18456 ◀──ssh -L──  127.0.0.1:18456  ◀──ssh -R──  Orca :6768
                         ~/.peer-bridge/17123.A
                         ~/.peer-bridge/18456.B   (empty pipes, only while connected)
```

Peer Bridge asks for both forwards on loopback (`127.0.0.1`) only. On the SSH host this holds
only while its sshd has `GatewayPorts no` (the default) or `clientspecified`; with
`GatewayPorts yes` the published Orca port would listen on every interface. Check with
`ss -ltn | grep 127.0.0.1` on the host while connected: you should see `127.0.0.1:` only.

## Requirements

- Orca 1.4.259 or newer on both computers.
- An SSH host both computers reach with **key-based** login (the tunnel runs with
  `BatchMode=yes` and never prompts). Any small Linux server works; it only forwards traffic,
  which costs next to nothing.
- `AllowTcpForwarding` enabled on that host (the OpenSSH default), and `GatewayPorts` not set
  to `yes`.

## Set up

1. Install the plugin on both computers and approve it: search for "Peer Bridge" under
   Settings → Plugins, or run `orca plugin install patrickschababerle/peer-bridge`.
2. Settings → Plugins → Peer Bridge, on each computer: set the **SSH host** (the same one
   everywhere). Optionally a **Computer name**; empty uses the Mac's name. No ports: each
   computer picks its own port on the SSH host once and keeps it.
3. Press **Connect** in the Peer Bridge panel (or the status bar item) on each computer. The
   panel lists every other computer connected to the same SSH host, as the SSH host reports it.
4. Press **Share this Orca with …** next to each computer once, on each side. The other
   computer adds this one by itself; it then appears under Settings → Remote Orca Servers as
   `peer-<computer name>`. Sharing again replaces it.

Works with more than two computers. When a computer shows up for the first time, the tunnel
reconnects once so it can reach it.

Turn on **Connect when Orca starts** to skip step 3 from then on.

## What it does and may do

- Opens one terminal named "Peer Bridge tunnel" in the focused workspace (or the one you set)
  and runs `ssh -N` with the two forwards in a reconnect loop.
- Reads that terminal's output to show the state: `off`, `connecting`, `connected` or `error`.
- Closes only the terminal it opened.
- Runs a small POSIX script on the SSH host for as long as the tunnel is up (sent with the ssh
  command, nothing installed). It keeps one empty named pipe for this computer,
  `~/.peer-bridge/<port>.<computer name>` (mode 600), and lists the other computers whose pipe
  exists and whose port listens. It removes the pipe, and the folder when empty, when the
  connection ends. The list of known computers lives in the plugin's storage on each computer.
- **Share** asks this computer's Orca for an access link and writes it into the other
  computer's pipe over ssh (on stdin, never in a command line). A pipe holds nothing on disk: the link goes straight from one ssh
  session to the other. The other computer checks the link (exact format, and it must dial
  back through the tunnel) and saves it as a remote Orca server, once per link.
- For pairing, runs Orca's own CLI (`orca pair`, `orca environment rm|add`) in a short-lived
  helper terminal, reads the result back and closes it again. A pasted link is checked first:
  exact `orca://pair?code=` format, and it must dial the other computer through the tunnel.

Approval asks for: its own settings and storage, reading workspaces (to find one for the
terminal), and opening, reading and closing terminals. All settings are validated before
anything is typed into a terminal: ports must be whole numbers, the SSH host may contain only
letters, digits, `.`, `_`, `-` and one `@`.

## Privacy

Repositories, worktrees, terminals and agents stay on the computer that runs them. The SSH
host stores nothing: while a tunnel is up it holds one empty named pipe per computer, which
disappears with the connection. Traffic is encrypted by SSH between each computer and the SSH host;
on the SSH host itself it passes between the two SSH sessions over loopback, so whoever has
root on that host could read it while it flows. On a host shared with other users, anyone
logged in there can also connect to the published port (Orca's pairing still has to accept
them) or take a computer's port first so its tunnel cannot start, and anyone able to write
your pipes (root, or your own account there) could list a fake computer or hand this computer
an access link to a different Orca. Use a host you control.

The SSH host needs a POSIX `sh` with `mkfifo`, `timeout`, `dd`, `base64` and `ss` (any common
Linux). Without them the tunnel still works; Share does not.

## Troubleshooting

| Panel shows | Meaning |
| --- | --- |
| `Permission denied (publickey)` | The key is not in `ssh-agent` or not accepted by the host. Test with `ssh <host>` in a terminal. |
| `remote port forwarding failed` | This computer's port is taken on the SSH host, often by a stale session. It clears within a minute, or set another port under "Port on the SSH host". |
| `Address already in use` | Another computer's port is taken on this computer, or a second tunnel runs. |
| `already running in another terminal` | A tunnel already runs on this computer: Disconnect, then close the extra terminal. |
| `Could not resolve hostname` | Check the SSH host setting or `~/.ssh/config`. |

## Develop

```sh
orca plugin validate .
orca plugin test .          # unit tests for config, command, status, worker and panel
orca plugin check .         # renders the panel with the worker
orca plugin dev watch .     # loads this folder into Orca; Ctrl-C unloads it
```

## Release

Bump `version` in `orca-plugin.json`, commit, then
`git tag -a vX.Y.Z -m vX.Y.Z && git push origin vX.Y.Z`. The directory picks up the newest tag;
status at https://www.onorca.dev/plugins/patrickschababerle/peer-bridge.

## License

MIT, see [LICENSE](LICENSE).

# Peer Bridge

Work in the Orca on your other computer from this one, through an SSH host both computers
can already log in to. No VPN client, nothing to install on either computer or on the
SSH host: Peer Bridge runs the `ssh` that ships with macOS and Linux in an Orca terminal and
keeps it connected. (Windows needs a POSIX `sh`, such as Git Bash or WSL, as the terminal shell.)

Typical use: a work laptop that may not run VPN software and a private laptop. Each one keeps
its own repositories, worktrees and agents; the other one connects to it as a remote Orca.

```
 computer A                    SSH host                     computer B
 Orca :6768  ──ssh -R──▶  127.0.0.1:16768  ◀──ssh -L──  127.0.0.1:16768 → A's Orca
 127.0.0.1:16769 ◀──ssh -L──  127.0.0.1:16769  ◀──ssh -R──  Orca :6768
```

Peer Bridge asks for both forwards on loopback (`127.0.0.1`) only. On the SSH host this holds
only while its sshd has `GatewayPorts no` (the default) or `clientspecified`; with
`GatewayPorts yes` the published Orca port would listen on every interface. Check with
`ss -ltn | grep 1676` on the host while connected: you should see `127.0.0.1:` only.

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
2. Settings → Plugins → Peer Bridge, on each computer:

   | Setting | Computer A | Computer B |
   | --- | --- | --- |
   | SSH host | `my-server` | `my-server` |
   | Publish port | `16768` | `16769` |
   | Peer port | `16769` | `16768` |

   One computer's publish port is the other's peer port.
3. Press **Connect** in the Peer Bridge panel (or the status bar item) on both computers.
4. Press **Share this Orca** in the panel on each computer once, as soon as the panel shows the
   other computer as `online`. The other computer adds this one by itself; it then appears under
   Settings → Remote Orca Servers as `peer-bridge-<peer port>`. Sharing again replaces it.
   (With only one direction configured, the panel offers a link to copy and paste instead.)

Turn on **Connect when Orca starts** to skip step 3 from then on.

## What it does and may do

- Opens one terminal named "Peer Bridge tunnel" in the focused workspace (or the one you set)
  and runs `ssh -N` with the two forwards in a reconnect loop.
- Reads that terminal's output to show the state: `off`, `connecting`, `connected` or `error`.
- Closes only the terminal it opened.
- Runs a small POSIX script on the SSH host for as long as the tunnel is up (sent with the ssh
  command, nothing installed): it reports whether the other computer's tunnel is up and keeps
  an empty mailbox for this computer, a named pipe `~/.peer-bridge/inbox-<publish port>`
  (mode 600). It removes the pipe, and the folder when empty, when the connection ends.
- **Share** asks this computer's Orca for an access link and writes it into the other
  computer's pipe over ssh. A pipe holds nothing on disk: the link goes straight from one ssh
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
them) or take the peer port first so your tunnel cannot start, and anyone able to write
your mailbox pipe (root, or your own account there) could hand this computer an access link to
a different Orca on the peer port. Use a host you control.

The SSH host needs a POSIX `sh` with `mkfifo`, `timeout`, `dd`, `base64` and `ss` (any common
Linux). Without them the tunnel still works; Share does not.

## Troubleshooting

| Panel shows | Meaning |
| --- | --- |
| `Permission denied (publickey)` | The key is not in `ssh-agent` or not accepted by the host. Test with `ssh <host>` in a terminal. |
| `remote port forwarding failed` | The publish port is taken on the SSH host, often by a stale session. It clears within a minute, or pick another port on both sides. |
| `Address already in use` | The peer port is taken on this computer. |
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

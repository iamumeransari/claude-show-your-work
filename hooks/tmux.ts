// Pictures inside tmux. Claude Code draws a picture as kitty Unicode
// placeholders, plain text tmux passes on, plus one command carrying the
// picture, which it sends without tmux's pass-through wrapper, so tmux drops
// it (#15). A forwarder on the pane (pipe-pane) copies each picture command
// back into the pane, wrapped: tmux unwraps it for the terminal around it,
// which then paints the placeholders. Claude Code only draws placeholders in
// tmux when started with FORCE set, and only Ghostty, kitty and Rex paint them.
import type { EngineInterface } from 'claude-code'

import { event } from './diagnostics'
import { runTool, state } from './state'

export const FORCE = 'CLAUDE_CODE_FORCE_TERMINAL_IMAGES'

// Reads the pane's output. Each kitty graphics command not already wrapped is
// wrapped for pass-through (q=2: the terminal's replies would come back as
// typed keys) and written into the pane once its output has been quiet for
// 30 ms, so it rarely lands inside one of Claude Code's own sequences. Claude
// Code can still write while it does (no tty write is atomic on macOS, not even
// 4 KB): a big picture goes in 4096-byte chunks, so a collision prints at most
// one chunk as text (the picture is still lost).
export const FORWARD_PL = String.raw`use strict; use IO::Select;
open(my $tty, '>', $ARGV[0]) or exit 1;
binmode STDIN; binmode $tty;
my $sel = IO::Select->new(\*STDIN);
my ($buf, @out) = ('');
sub wrap { "\ePtmux;\e\e_G$_[0]" . (defined $_[1] ? ";$_[1]" : '') . "\e\e\\\e\\" }
while (1) {
  if ($sel->can_read(@out ? 0.03 : undef)) {
    my $n = sysread(STDIN, my $chunk, 1 << 16);
    last unless $n;
    $buf .= $chunk;
    while ((my $i = index($buf, "\e_G")) >= 0) {
      my $j = index($buf, "\e\\", $i + 3);
      # Keep the byte before it: if this is our own wrapped copy ("\ePtmux;\e\e_G"),
      # its doubled ESC must still be there when the rest arrives, or it is wrapped
      # again, and every copy loops back through the pane.
      if ($j < 0) { $buf = substr($buf, $i > 0 ? $i - 1 : 0); last }
      my $cmd = substr($buf, $i + 3, $j - $i - 3);
      my $wrapped = $i > 0 && substr($buf, $i - 1, 1) eq "\e";
      $buf = substr($buf, $j + 2);
      next if $wrapped;
      my ($keys, $data) = split /;/, $cmd, 2;
      my @keys = grep { !/^q=/ } split /,/, $keys;
      # A big picture goes as 4096-byte chunks (m=1 … m=0), each in a write of
      # its own. Claude Code's output landing inside a write ends the pass-through
      # at its ESC \ and prints the rest as text; most land between writes, and
      # one that doesn't prints at most one chunk, not the whole picture.
      if (defined $data && length($data) > 4096 && !grep { /^m=/ } @keys) {
        my @parts = unpack '(a4096)*', $data;
        for my $n (0 .. $#parts) {
          my $m = $n < $#parts ? 1 : 0;
          push @out, wrap($n ? "m=$m,q=2" : join(',', @keys, 'q=2', "m=$m"), $parts[$n]);
        }
      } else { push @out, wrap(join(',', @keys, 'q=2'), $data) }
    }
    # 3 bytes, not 2, for the same reason: a read can end in our copy's "\e\e_".
    $buf = substr($buf, -3) if index($buf, "\e_G") < 0 && length($buf) > 3;
  } elsif (@out) {
    for my $w (@out) {
      my $done = 0;
      while ($done < length $w) {
        my $n = syswrite($tty, $w, length($w) - $done, $done);
        last unless defined $n;
        $done += $n;
      }
    }
    @out = ();
  }
}
`

// What tmux was asked, so session end can undo it.
let forwarding = ''

// The terminal around tmux, from the version it told tmux (`ghostty 1.2.3`,
// `WezTerm 20240203-...`): one of NO_PLACEHOLDERS' keys, or ''.
export const outerOf = (termtype: string) => (/^(warp|wezterm|konsole)\b/i.exec(termtype)?.[1] ?? '').toLowerCase()

// Starts the forwarder on this pane: false where it can't (pictures not
// forced on, a terminal around tmux that can't paint placeholders, another
// pipe-pane already running, an old tmux), and the picture then shows a
// notice. A terminal it can't paint in becomes state.terminalName.
export async function forwardPictures($: EngineInterface): Promise<boolean> {
  const pane = (await $.env.get('TMUX_PANE')) ?? ''
  if (!pane) return false
  const tmux = (args: string[]) => Promise.resolve().then(() => runTool($, ['tmux', ...args])).catch(() => null)
  const facts = await tmux(['display', '-p', '-t', pane, '#{pane_tty}\t#{pane_pipe}\t#{client_termtype}'])
  const [tty, piped, outer] = (facts?.exitCode === 0 ? facts.stdout.trim() : '').split('\t')
  event('tmux', { tty, piped, outer })
  state.outerTerminal = (/^(ghostty|kitty|rex)\b/i.exec(outer ?? '')?.[1] ?? '').toLowerCase()
  if (outerOf(outer ?? '') && !state.trustsPlaceholders) {
    state.terminalName = outerOf(outer ?? '')
    return false
  }
  if (!/^(1|true|on|yes)$/i.test((await $.env.get('CLAUDE_CODE_FORCE_TERMINAL_IMAGES')) ?? '')) {
    // Claude Code reads it only at launch: this one needs a restart (the
    // notice copies the command), new tmux panes get it from tmux.
    await tmux(['set-environment', '-g', 'CLAUDE_CODE_FORCE_TERMINAL_IMAGES', '1'])
    return false
  }
  if (!tty?.startsWith('/dev/') || piped === '1') return false
  const script = `${state.TMP}/tmux-forward.pl`
  await $.fs.write(script, FORWARD_PL)
  // This pane only: the person's own tmux settings are left as they are.
  const passthrough = await tmux(['set', '-p', '-t', pane, 'allow-passthrough', 'on'])
  if (passthrough?.exitCode !== 0) return false
  const piping = await tmux(['pipe-pane', '-O', '-t', pane, `exec perl '${script.replace(/'/g, "'\\''")}' '${tty}'`])
  if (piping?.exitCode !== 0) return false
  forwarding = pane
  return true
}

export async function stopForwarding($: EngineInterface) {
  if (!forwarding) return
  const pane = forwarding
  forwarding = ''
  await Promise.resolve().then(() => runTool($, ['tmux', 'pipe-pane', '-t', pane])).catch(() => undefined)
}

// Timer alarm: beeps, vibrates and shows a notice that sits above every screen,
// so a timer started on step 5 still gets your attention on step 8 or on the
// ingredients list. Audio must be unlocked by a tap first (browser rule), which
// happens when a timer is started.

let audio = null;
let ringing = null; // { interval, stopAt }
let notice = null;

export function unlockAudio() {
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === "suspended") audio.resume();
  } catch {
    audio = null; // no Web Audio: we still vibrate and show the notice
  }
}

// Ring until stopped (or for a minute at most).
export function ring({ title, detail, href }) {
  stop();
  showNotice({ title, detail, href });
  const pulse = () => {
    beep(0);
    beep(0.25);
    navigator.vibrate?.([300, 150, 300]);
  };
  pulse();
  ringing = { interval: setInterval(pulse, 1500), stopAt: Date.now() + 60_000 };
  ringing.timeout = setTimeout(stop, 60_000);
}

export function stop() {
  if (ringing) {
    clearInterval(ringing.interval);
    clearTimeout(ringing.timeout);
    ringing = null;
  }
  navigator.vibrate?.(0);
  notice?.remove();
  notice = null;
}

function beep(delay) {
  if (!audio) return;
  try {
    const t = audio.currentTime + delay;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = "sine";
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.4, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    osc.connect(gain).connect(audio.destination);
    osc.start(t);
    osc.stop(t + 0.22);
  } catch {
    // ignore audio failures; vibration and the notice still work
  }
}

function showNotice({ title, detail, href }) {
  notice = document.createElement("div");
  notice.className = "alarm";
  notice.setAttribute("role", "alertdialog");
  notice.setAttribute("aria-labelledby", "alarm-title");

  const text = document.createElement("div");
  const heading = document.createElement("p");
  heading.id = "alarm-title";
  heading.className = "alarm-title";
  heading.textContent = title;
  const sub = document.createElement("p");
  sub.className = "alarm-detail";
  sub.textContent = detail ?? "";
  text.append(heading, sub);

  const stopButton = document.createElement("button");
  stopButton.type = "button";
  stopButton.className = "alarm-stop";
  stopButton.textContent = "Stop";
  stopButton.addEventListener("click", () => {
    stop();
    if (href && location.hash !== href) location.hash = href;
  });

  notice.append(text, stopButton);
  document.body.append(notice);
  stopButton.focus();
}

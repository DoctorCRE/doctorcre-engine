export type TurnstileOptions = {
  sitekey: string;
  action: string;
  cData: string;
  size: "compact" | "flexible";
  "refresh-expired": "never";
  callback(): void;
  "error-callback"(): void;
  "expired-callback"(): void;
  "timeout-callback"(): void;
  "unsupported-callback"(): void;
};

type Turnstile = {
  render(target: HTMLElement, options: TurnstileOptions): string;
  remove(widget: string): void;
};

function isTurnstile(value: unknown): value is Turnstile {
  return (
    typeof value === "object" &&
    value !== null &&
    "render" in value &&
    typeof value.render === "function" &&
    "remove" in value &&
    typeof value.remove === "function"
  );
}

function turnstile() {
  const value = "turnstile" in window ? window.turnstile : undefined;
  return isTurnstile(value) ? value : undefined;
}

function loadScript() {
  return new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      reject(new Error("Verification unavailable"));
    };
    document.head.append(script);
  });
}

function bindSignIn() {
  const form = document.querySelector("#portal-sign-in");
  const status = document.querySelector("#portal-status");
  const retry = document.querySelector("#portal-retry");
  const challenge = document.querySelector("#portal-turnstile");
  if (
    !(form instanceof HTMLFormElement) ||
    !(retry instanceof HTMLElement) ||
    !(challenge instanceof HTMLElement) ||
    !status
  )
    return;
  const submit = form.querySelector("button");
  const retryButton = retry.querySelector("button");
  const nonce = form.elements.namedItem("nonce");
  const { sitekey, action } = challenge.dataset;
  if (!submit || !retryButton || !(nonce instanceof HTMLInputElement) || !sitekey || !action) return;
  let widget: string | undefined;

  const unavailable = (message = "Verification couldn’t finish. Please try again.") => {
    submit.disabled = true;
    status.textContent = message;
    retry.hidden = false;
  };

  const renderVerification = async (refresh: boolean) => {
    submit.disabled = true;
    retry.hidden = true;
    status.textContent = "";
    try {
      if (refresh) {
        const response = await fetch(location.href, {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) return unavailable();
        const data: unknown = await response.json();
        if (typeof data !== "object" || data === null || !("nonce" in data) || typeof data.nonce !== "string")
          return unavailable();
        nonce.value = data.nonce;
      }
      if (!turnstile()) await loadScript();
      const provider = turnstile();
      if (!provider) return unavailable();
      if (widget !== undefined) provider.remove(widget);
      widget = provider.render(challenge, {
        sitekey,
        action,
        cData: nonce.value,
        size: matchMedia("(max-width: 359px)").matches ? "compact" : "flexible",
        "refresh-expired": "never",
        callback: () => {
          submit.disabled = false;
        },
        "error-callback": () => unavailable(),
        "expired-callback": () => unavailable(),
        "timeout-callback": () => unavailable(),
        "unsupported-callback": () => unavailable(),
      });
    } catch {
      unavailable();
    }
  };

  retryButton.addEventListener("click", () => void renderVerification(true));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    submit.disabled = true;
    const body = new URLSearchParams();
    for (const [name, value] of new FormData(form)) {
      if (typeof value === "string") body.append(name, value);
    }
    try {
      const response = await fetch(form.action, {
        method: "POST",
        body,
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 429) return unavailable("Too many sign-in requests. Wait a minute, then try again.");
      if (response.status !== 202) return unavailable();
      const data: unknown = await response.json();
      if (typeof data !== "object" || data === null || !("message" in data) || typeof data.message !== "string")
        return unavailable();
      form.hidden = true;
      retry.hidden = true;
      status.textContent = data.message;
    } catch {
      unavailable();
    }
  });
  void renderVerification(false);
}

bindSignIn();

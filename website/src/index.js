// Cloudflare Worker for the specyai site.
//
// Serves the static Hugo build (public/) via the ASSETS binding and handles the
// contact form POST at /api/contact, sending the message by email through the
// Cloudflare Email Service `send_email` binding (env.EMAIL).
//
// Config lives in wrangler.jsonc: the ASSETS + send_email bindings and the
// CONTACT_TO / CONTACT_FROM vars. The Email Service setup (Email Routing enabled,
// destination address verified, sender domain onboarded) is done in the dashboard.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/contact") {
      return handleContact(request, env);
    }
    // Everything else is a static asset (respects not_found_handling: 404-page).
    return env.ASSETS.fetch(request);
  },
};

async function handleContact(request, env) {
  const wantsJson = (request.headers.get("accept") || "").includes("application/json");

  if (request.method !== "POST") {
    return respond(wantsJson, 405, "Method not allowed.");
  }

  let form;
  try {
    form = await request.formData();
  } catch {
    return respond(wantsJson, 400, "Could not read the form.");
  }

  // Honeypot: a field hidden from humans that bots tend to fill. If it has a
  // value, silently accept and drop — the bot gets a success, we send nothing.
  if (String(form.get("specy_hp_field") || "").trim() !== "") {
    return respond(wantsJson, 200, "Thanks — we'll be in touch.");
  }

  const name = String(form.get("name") || "").trim();
  const email = String(form.get("email") || "").trim();
  const message = String(form.get("message") || "").trim();

  if (!name || !email || !message) {
    return respond(wantsJson, 400, "Please fill in your name, email, and message.");
  }
  if (!EMAIL_RE.test(email) || email.length > 254) {
    return respond(wantsJson, 400, "Please enter a valid email address.");
  }
  if (name.length > 200 || message.length > 5000) {
    return respond(wantsJson, 400, "That message is a bit too long.");
  }

  const text =
    "New contact from the Specy website\n\n" +
    "Name:  " + name + "\n" +
    "Email: " + email + "\n\n" +
    "Message:\n" + message + "\n";

  const html =
    "<h2>New contact from the Specy website</h2>" +
    "<p><strong>Name:</strong> " + esc(name) + "<br>" +
    "<strong>Email:</strong> <a href=\"mailto:" + esc(email) + "\">" + esc(email) + "</a></p>" +
    "<p style=\"white-space:pre-wrap\">" + esc(message) + "</p>";

  try {
    await env.EMAIL.send({
      to: env.CONTACT_TO,
      from: env.CONTACT_FROM,
      subject: "Specy contact — " + name,
      text,
      html,
    });
  } catch (err) {
    console.error("EMAIL.send failed:", err && err.message);
    return respond(wantsJson, 502, "Sorry — sending failed. Please email us directly.");
  }

  return respond(wantsJson, 200, "Thanks — we'll be in touch.");
}

function respond(wantsJson, status, message) {
  const ok = status >= 200 && status < 300;
  if (wantsJson) {
    return new Response(JSON.stringify({ ok, message }), {
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }
  // No-JS fallback: a minimal self-contained thank-you / error page.
  const title = ok ? "Message sent" : "Something went wrong";
  const heading = ok ? "Thanks — we'll be in touch." : "Something went wrong";
  const body =
    "<!doctype html><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
    "<title>" + title + "</title>" +
    "<div style=\"font-family:system-ui,sans-serif;max-width:32rem;margin:6rem auto;padding:0 1.5rem;text-align:center\">" +
    "<h1 style=\"font-size:1.5rem;color:#1B2A35\">" + heading + "</h1>" +
    "<p style=\"color:#475569\">" + esc(message) + "</p>" +
    "<p><a href=\"/#contact\" style=\"color:#E46863\">Back to the site</a></p></div>";
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

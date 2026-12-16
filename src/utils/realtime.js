// Real-time signals for the Velte frontend.
//
// The browser socket server lives in the Next.js process, so this API tells it
// when something changed by posting to `/api/internal/realtime`. A signal
// carries only an entity name and an id (or a user id for a new notification).
// Clients refetch through their own authorised endpoints, so no data travels
// over the socket.
//
// Best effort by design: with no secret or no frontend URL configured, or if
// the frontend is unreachable, this does nothing and the app falls back to
// refetching on focus and polling. A signal can never fail a request.

const COALESCE_MS = 250;
const TIMEOUT_MS = 3000;

const pending = new Map();

function configured() {
  return Boolean(process.env.FRONTEND_URL && process.env.REALTIME_INTERNAL_SECRET);
}

function post(event) {
  const base = process.env.FRONTEND_URL.replace(/\/+$/, "");
  fetch(`${base}/api/internal/realtime`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-realtime-internal-secret": process.env.REALTIME_INTERNAL_SECRET,
    },
    body: JSON.stringify(event),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => {});
}

/**
 * Fire a signal. Repeats of the same signal inside a short window collapse
 * into one, so a request that saves a document several times sends one event.
 */
export function emitRealtime(event) {
  try {
    if (!configured()) return;
    const key = `${event.type}:${event.entity || ""}:${event.entityId || ""}:${event.userId || ""}`;
    if (pending.has(key)) return;
    pending.set(
      key,
      setTimeout(() => {
        pending.delete(key);
        post(event);
      }, COALESCE_MS),
    );
  } catch {
    // never let a signal break the write that caused it
  }
}

export function emitEntityChanged(entity, entityId) {
  if (!entityId) return;
  emitRealtime({ type: "entity", entity, entityId: String(entityId) });
}

export function emitNotification(userId) {
  if (!userId) return;
  emitRealtime({ type: "notify", userId: String(userId) });
}

/**
 * Mongoose plugin: signal on every save and on id-targeted updates.
 * `idOf(doc)` picks the id clients key on (a gig application signals its gig).
 */
export function realtimeSignal(
  schema,
  { entity, idOf = (doc) => doc?._id, queries = true },
) {
  schema.post("save", function (doc) {
    emitEntityChanged(entity, idOf(doc));
  });
  if (!queries) return;
  const onQuery = function () {
    const filter = typeof this.getFilter === "function" ? this.getFilter() : null;
    if (filter?._id) emitEntityChanged(entity, filter._id);
  };
  schema.post("updateOne", onQuery);
  schema.post("findOneAndUpdate", onQuery);
}

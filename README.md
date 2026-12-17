# AgroHub

AgroHub is a Vite/React marketplace with a small Node.js server for its Gemini-backed insights. The browser never receives the Gemini key. AI requests use three fixed, validated operations (`location`, `price`, and `weather`); there is no arbitrary-prompt endpoint.

## Requirements

- Node.js 20.12+ (Node 20.19+ recommended)
- A Gemini API key for live AI responses

## Local setup

1. Install dependencies: `npm install`
2. Create `.env.local` in the project root (ignored by Git) with:
   ```dotenv
   GEMINI_API_KEY=your_key_here
   ```
3. Start the API and Vite dev servers together: `npm run dev`
4. Open `http://localhost:3000`. Vite forwards `/api/*` requests to the private local Node API on port 3001.

The key is read by `server.mjs` only at runtime; do not use a `VITE_` prefix, put it in client code, or add it to build-time Vite config. Without a key, API calls return 503, the dashboard reports unavailable insights, and location resolution uses a Kampala fallback.

## Tests and production

- Run the automated validation/API tests: `npm test`
- Build the client bundle: `npm run build`
- Start the production Node server: set `GEMINI_API_KEY` in the deployment platform's server-side secret/environment settings, then run `npm start`.

The production server serves `dist/` and `/api/` from the same origin. Set `PORT` to the platform-provided port (defaults to 3001); it binds to `127.0.0.1` by default. If your platform requires a public interface, set `HOST=0.0.0.0` and place the service behind its HTTPS ingress/reverse proxy. Deploy as a Node service that runs both the build step and `npm start`; static-only hosting will not provide the private AI API. If frontend and API are deployed separately, configure the frontend host/reverse proxy to forward `/api/*` to the Node service and protect the Node service from direct public access where possible.

## Security controls and limits

- Only `POST /api/ai/location`, `/api/ai/price`, and `/api/ai/weather` are implemented; each accepts exact, bounded fields and server-owned prompt templates.
- Request bodies are capped at 4 KiB. Per client socket IP, the API allows 20 requests per minute, with at most four AI calls in flight. An upstream quota response pauses further model calls for five minutes. These are basic in-process limits (they reset on restart and are not shared between replicas); use an edge/WAF or a shared rate-limit store if you scale or expose it broadly.
- The server validates model output before returning it and does not expose upstream error details. Do not log or return the API key.
- If a Gemini key was previously used in a browser bundle or otherwise exposed, revoke/rotate it in Google AI Studio before deployment. Removing it from new bundles does not invalidate an already exposed key.

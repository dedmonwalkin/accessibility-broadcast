# Accessibility Broadcast (Standalone)

This is a standalone extraction of the live accessibility pipeline:
- RTMP/SRT ingest session APIs
- captions (WebVTT/TTML)
- audio description
- sign script + 2D/basic-sign-card overlay
- viewer personalization profiles
- feedback + ad-session reporting

## Run

```bash
npm start
```

Server defaults to `http://localhost:3000`.

## Test

```bash
npm test
```

## Live delivery

Original captions are emitted before translation. Selected-language updates
follow with the same segment ID, and SSE snapshots recover missed updates on
reconnection. See [the event contract and timing notes](docs/live-caption-delivery.md).

## Quick Start

```bash
curl -X POST http://localhost:3000/v1/streams \
  -H 'content-type: application/json' \
  -d '{
    "name":"Arena Main Feed",
    "output_languages":["en-US","es-ES"],
    "sign_languages":["ASL","BSL"],
    "sign_presentation_mode":"avatar_2d"
  }'
```

```bash
curl -X POST http://localhost:3000/v1/streams/<STREAM_ID>/start \
  -H 'content-type: application/json' \
  -d '{"protocol":"rtmp","source_url":"rtmp://encoder.local/live/main"}'
```

With the default `mock` provider, starting a stream publishes three demo
segments so there is something to look at, and the viewer page labels the
stream as demo content. With `MODEL_PROVIDER=http` a stream starts empty and
shows only what the gateway produces.

```bash
curl -X POST http://localhost:3000/v1/viewers \
  -H 'content-type: application/json' \
  -d '{
    "stream_id":"<STREAM_ID>",
    "display_name":"Viewer A",
    "preferences":{
      "caption_language":"es-ES",
      "caption_style":"simplified",
      "audio_description_style":"concise",
      "sign_presentation_mode":"basic_signs_book"
    }
  }'
```

```bash
curl "http://localhost:3000/v1/streams/<STREAM_ID>/captions?viewer_id=<VIEWER_ID>"
curl "http://localhost:3000/v1/streams/<STREAM_ID>/audio-description?viewer_id=<VIEWER_ID>"
curl "http://localhost:3000/v1/streams/<STREAM_ID>/sign-overlay?viewer_id=<VIEWER_ID>"
```

## OpenAPI + SDK

- OpenAPI: `openapi/openapi.yaml`
- JS SDK: `sdk/js`

## Optional model gateway stub

```bash
npm run start:model-gateway
```

Set:

```bash
export MODEL_PROVIDER=http
export MODEL_HTTP_BASE_URL=http://localhost:4011
# Outbound http:// and private addresses are refused by default, in every
# environment. Opt in for the local stub only:
export MODEL_PROVIDER_ALLOWED_HOSTS=localhost
```

The included stub does not transcribe: it answers with a random sample phrase
and marks it `demo: true`, so the viewer labels those streams as demo content
too. Real captions need a gateway that performs speech-to-text.

If the gateway is unreachable or misconfigured, requests fail with a typed
error (`model_provider_unavailable` or `model_provider_misconfigured`) and no
output is published; the server does not fall back to mock captions. See
[docs/live-caption-delivery.md](docs/live-caption-delivery.md#model-gateway-failures).

AssemblyAI предоставляет `Voice Agent API` — это speech-to-speech решение, которое объединяет в одном эндпоинте:

STT (Speech-to-Text) — Universal-3.5 Pro Streaming
LLM — интеграция с OpenAI, Anthropic, Google и др.
TTS (Text-to-Speech) — Rime, Cartesia, ElevenLabs и др.
Управление диалогом (turn detection)
Это полный стек для голосовых агентов в реальном времени.

Подробнее: https://www.assemblyai.com/docs/voice-agents/voice-agent-api, и https://www.assemblyai.com/docs/voice-agents/best-practices

LLM — 3 варианта:

**Managed model** (по умолчанию) — AssemblyAI предоставляет свою модель, ничего настраивать не нужно.
**LLM Gateway** — используете Claude, GPT, Gemini и др. через один AssemblyAI API ключ, без отдельных аккаунтов у провайдеров.
**custum LLM** — указываете свой OpenAI-compatible endpoint + свой api_key провайдера.

TTS — AssemblyAI предоставляет голоса (например alba) без необходимости подключать сторонние аккаунты.

Итого: можно обойтись только одним AssemblyAI ключом.

**Voice Agent API Price**: $4.50/hr
Подключение по WebSocket: Оплата начисляется за все время, пока открыт сеанс (WebSocket).
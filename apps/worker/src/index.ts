import { createApp } from './app';

const port = Number(process.env.WORKER_PORT ?? process.env.PORT ?? 4100);

createApp().listen(port, () => {
  // Structured logging arrives in part 2; this line only confirms the service started.
  // eslint-disable-next-line no-console
  console.log(`@sealdoc/worker listening on http://localhost:${port}`);
});

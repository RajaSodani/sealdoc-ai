import { createApp } from './app';

const port = Number(process.env.API_PORT ?? process.env.PORT ?? 4000);

createApp().listen(port, () => {
  // Structured logging arrives in part 2; this line only confirms the service started.
  // eslint-disable-next-line no-console
  console.log(`@sealdoc/api listening on http://localhost:${port}`);
});

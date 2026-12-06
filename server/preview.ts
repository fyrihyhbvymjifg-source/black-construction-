import { createApp } from './app.js';
createApp(null, null).listen(Number(process.env.PORT ?? '3000'), '0.0.0.0');

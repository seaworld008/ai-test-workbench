// @ts-check
import { operate } from './controller.mjs';

const settings = JSON.parse(process.env.AITEST_WORKER_OPTIONS || '{}');
delete process.env.AITEST_WORKER_OPTIONS;
if (settings.ownerId && settings.target) await operate(settings, true);

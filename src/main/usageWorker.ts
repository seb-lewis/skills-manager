import { parentPort, workerData } from 'node:worker_threads';
import { scanUsage } from './usage';

const send = (report: Awaited<ReturnType<typeof scanUsage>>) => parentPort!.postMessage(report);
scanUsage(workerData.home, send).then(send);

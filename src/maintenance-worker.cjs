'use strict';
const {Worker} = require('node:worker_threads');

// Reserve one idle worker for the first due job. Ownership passes to the job on take().
class MaintenanceWorker {
  constructor(file, resourceLimits) {
    this.file = file;
    this.resourceLimits = resourceLimits;
  }
  create() {return new Worker(this.file, {execArgv: [], resourceLimits: this.resourceLimits});}
  warm() {
    if (this.idle) return this.idle;
    let worker;
    try {worker = this.create();} catch {return;}
    this.idle = worker;
    this.expiry = setTimeout(() => this.dispose(), 30000);
    this.expiry.unref();
    const forget = () => {
      if (this.idle === worker) {this.idle = undefined; clearTimeout(this.expiry);}
    };
    worker.once('exit', forget);
    worker.once('error', forget);
    worker.unref();
    return worker;
  }
  take() {
    const worker = this.idle || this.create();
    this.idle = undefined;
    clearTimeout(this.expiry);
    worker.ref();
    return worker;
  }
  dispose() {
    clearTimeout(this.expiry);
    this.idle?.terminate().catch(() => {});
    this.idle = undefined;
  }
}
module.exports = {MaintenanceWorker};

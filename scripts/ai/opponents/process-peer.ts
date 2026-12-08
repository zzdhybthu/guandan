import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

/** One outstanding request per benchmark worker keeps model loads out of
 * individual decisions. Python model dependencies stay outside the website. */
export function processPeer(executable: string, args: string[]) {
  const child = spawn(executable,args,{stdio:['pipe','pipe','inherit'],
    env:{...process.env,OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1',MKL_NUM_THREADS:'1'}});
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  return {
    async request(observation: unknown) {
      child.stdin.write(JSON.stringify(observation)+'\n');
      const line = await lines.next();
      if (line.done) throw Error('Benchmark process exited: '+executable);
      return JSON.parse(line.value);
    },
    close() { child.stdin.end(); },
  };
}

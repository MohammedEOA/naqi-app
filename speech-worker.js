// Worker: the speech network, beside the main one so that both work at the same time.
import { oneThread, setWasm, speechSession, newSpeech } from './load.js';

oneThread();
const sessions = {};
let speech, chain = Promise.resolve();

onmessage = ({ data: m }) => {
  chain = chain.then(async () => {
    if (m.kind === 'start') { // a new recording: the network is loaded once, its memory of the sound starts afresh
      if (m.wasm) setWasm(m.wasm);
      sessions[m.model] ||= await speechSession(m.model, m.net);
      speech = newSpeech(sessions[m.model]);
      postMessage({ id: m.id });
    } else {
      const w = await speech.push(m.l, m.r);
      postMessage({ id: m.id, w }, [w.buffer]);
    }
  }).catch(e => postMessage({ id: m.id, error: String(e && e.message || e) }));
};

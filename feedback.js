// The note box at the foot of the page. Only what is typed here leaves the device.
import { contact } from './contact.js';

const URL_ = 'https://drlftdvqppeywmwjfvvg.supabase.co/functions/v1/naqi-feedback';
const $ = id => document.getElementById(id);
let warned = false;

const say = (text, bad = true) => { $('fbnote').textContent = text; $('fbnote').classList.toggle('bad', bad); };
const reset = () => { warned = false; $('fbsend').textContent = 'أرسل'; say(''); };

$('fbopen').onclick = () => { $('fbopen').hidden = true; $('fbdone').hidden = true; $('fbform').hidden = false; $('fbtext').focus(); };
$('fbtext').oninput = reset;
$('fbcontact').oninput = reset;

$('fbform').onsubmit = async e => {
  e.preventDefault();
  const message = $('fbtext').value.trim(), who = contact($('fbcontact').value);
  if (message.length < 3) { say('اكتب رسالتك أولًا.'); $('fbtext').focus(); return; }
  if (who.error) { say(who.error); $('fbcontact').focus(); return; }
  if (!who.value && !warned) {
    warned = true; $('fbsend').textContent = 'أرسل دون وسيلة رد';
    say('لم تسجّل بريدًا أو رقم واتساب، فلن نستطيع الرد عليك. اكتبه، أو اضغط الزر مرة أخرى للإرسال دونه.'); return;
  }
  $('fbsend').disabled = true; say('يُرسل…', false);
  try {
    const r = await fetch(URL_, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, contact: who.value }), signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(r.status);
    $('fbform').reset(); reset(); $('fbform').hidden = true; $('fbdone').hidden = false; $('fbopen').hidden = false;
  } catch (err) {
    console.warn(err);
    say('تعذر الإرسال. تأكد من اتصالك بالإنترنت ثم أعد المحاولة، ورسالتك باقية هنا.');
  }
  $('fbsend').disabled = false;
};

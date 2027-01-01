// What a person typed as the way to answer them: an e-mail address, or a phone number with its country code.
// Returns { value } when usable ('' when nothing was typed), or { error } saying what to fix.
const CODES = { 966: [9, 'السعودية'], 249: [9, 'السودان'], 971: [9, 'الإمارات'], 965: [8, 'الكويت'], 974: [8, 'قطر'], 973: [8, 'البحرين'],
  968: [8, 'عُمان'], 967: [9, 'اليمن'], 962: [9, 'الأردن'], 964: [10, 'العراق'], 20: [10, 'مصر'], 218: [9, 'ليبيا'], 216: [8, 'تونس'], 213: [9, 'الجزائر'], 212: [9, 'المغرب'] };
const ltr = s => '\u2066' + s + '\u2069';

export function contact(typed) {
  const s = typed.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
    .replace(/[\u200e\u200f\u2066-\u2069]/g, '').trim();
  if (!s) return { value: '' };
  if (s.includes('@')) return /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*\.[A-Za-z]{2,}$/.test(s) ? { value: s } : { error: 'البريد غير صحيح. مثال: ' + ltr('name@example.com') };
  if (!/^\+?[\d\s().-]+$/.test(s)) return { error: 'اكتب بريدًا صحيحًا، أو رقمًا يبدأ بمفتاح الدولة مثل ' + ltr('+966501234567') };
  const n = s.replace(/[\s().-]/g, '').replace(/^00/, '+');
  if (!n.startsWith('+')) return { error: 'أضف مفتاح الدولة قبل الرقم، مثل ' + ltr('+966501234567') + ' للسعودية أو ' + ltr('+249912345678') + ' للسودان.' };
  const code = Object.keys(CODES).find(c => n.startsWith('+' + c));
  if (code) {
    const [len, land] = CODES[code], rest = n.slice(code.length + 1);
    if (rest.startsWith('0')) return { error: 'احذف الصفر الذي بعد مفتاح الدولة ' + ltr('+' + code) + '.' };
    if (rest.length !== len) return { error: `الرقم ${rest.length < len ? 'ناقص' : 'زائد'}: رقم ${land} فيه ${len} أرقام بعد ${ltr('+' + code)}.` };
    if (code === '966' && rest[0] !== '5') return { error: 'رقم الجوال السعودي يبدأ بعد المفتاح بالرقم 5.' };
  } else if (!/^\+[1-9]\d{7,14}$/.test(n)) return { error: 'الرقم غير مكتمل. تأكد من مفتاح الدولة وبقية الأرقام.' };
  return { value: n };
}

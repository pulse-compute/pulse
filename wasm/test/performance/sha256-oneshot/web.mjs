const prepared = new Uint8Array(1048576).fill(97)
addEventListener('fetch', event=>event.respondWith(handle()))
async function handle(){
 const hash = await crypto.subtle.digest('SHA-256',prepared)
 const hex = Array.from(new Uint8Array(hash), b=>b.toString(16).padStart(2,'0')).join('')
 return new Response(JSON.stringify({status:'ok',byteLength:prepared.byteLength,sha256:hex}))
}

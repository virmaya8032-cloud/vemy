// Camera lifecycle shared by the recorder; no Firebase or account changes.
export const stopCamera = stream => stream?.getTracks().forEach(track => track.stop());
export function cameraError(error) {
 const messages={NotAllowedError:'Benarkan kamera dan mikrofon dalam tetapan laman pelayar, kemudian cuba semula.',NotFoundError:'Kamera tidak ditemui. Sambungkan kamera atau pilih muat naik video.',NotReadableError:'Kamera sedang digunakan aplikasi lain. Tutup aplikasi itu dan cuba semula.',OverconstrainedError:'Kamera yang diminta tidak tersedia pada peranti ini.',SecurityError:'Akses kamera disekat oleh pelayar. Buka Tiotik melalui HTTPS.'};
 return messages[error?.name] || error?.message || 'Kamera tidak dapat dibuka.';
}
export async function requestCamera(devices, facing, previousId='') {
 const base={width:{ideal:720},height:{ideal:1280},frameRate:{ideal:30}};
 let stream;
 try { stream=await devices.getUserMedia({video:{...base,facingMode:{exact:facing}},audio:{echoCancellation:true,noiseSuppression:true}}); }
 catch(error) {
  if(!['OverconstrainedError','NotFoundError'].includes(error.name))throw error;
  const cameras=(await devices.enumerateDevices()).filter(d=>d.kind==='videoinput');
  const other=previousId?cameras.find(d=>d.deviceId&&d.deviceId!==previousId):null;
  if(previousId&&!other)throw new Error('Peranti ini hanya menyediakan satu kamera. Kamera asal akan dibuka semula.');
  stream=await devices.getUserMedia({video:other?{...base,deviceId:{exact:other.deviceId}}:{...base,facingMode:{ideal:facing}},audio:{echoCancellation:true,noiseSuppression:true}});
 }
 const track=stream.getVideoTracks()[0];
 if(!track||track.readyState==='ended'){stopCamera(stream);throw new Error('Tiada aliran video aktif daripada kamera.');}
 const settings=track.getSettings?.()||{};
 if(previousId&&settings.deviceId===previousId){stopCamera(stream);throw new Error('Kamera kedua tidak tersedia. Kamera asal akan dibuka semula.');}
 return {stream,facing:settings.facingMode||facing,deviceId:settings.deviceId||''};
}
export async function playCameraPreview(video,stream,timeout=12000) {
 video.muted=true;video.defaultMuted=true;video.autoplay=true;video.playsInline=true;
 video.setAttribute('muted','');video.setAttribute('playsinline','');video.setAttribute('webkit-playsinline','');
 video.srcObject=stream;
 // Do not hide autoplay failures: the recorder provides a visible retry gesture.
 let playTimer;
 try { await Promise.race([video.play(),new Promise((_,reject)=>{playTimer=setTimeout(()=>reject(new Error('Pratonton belum bermula. Tekan Cuba kamera semula.')),timeout);})]); }finally{clearTimeout(playTimer);}
 if(video.readyState>=2&&video.videoWidth>0&&video.videoHeight>0)return;
 await new Promise((resolve,reject)=>{
  const cleanup=()=>{clearTimeout(timer);video.removeEventListener('loadeddata',ready);video.removeEventListener('resize',ready);video.removeEventListener('error',failed);};
  const ready=()=>{if(video.readyState>=2&&video.videoWidth>0&&video.videoHeight>0){cleanup();resolve();}};
  const failed=()=>{cleanup();reject(new Error('Pratonton kamera gagal dimuatkan. Tekan Cuba kamera semula.'));};
  const timer=setTimeout(()=>{cleanup();reject(new Error('Kamera belum menghantar gambar. Tutup aplikasi kamera lain dan tekan Cuba kamera semula.'));},timeout);
  video.addEventListener('loadeddata',ready);video.addEventListener('resize',ready);video.addEventListener('error',failed);ready();
 });
}

const field=document.querySelector('input');
const button=document.querySelector('button');
const note=document.querySelector('#note');
const valid=value=>/^[\w-]{32}$/.test(value);
const supplied=location.hash.slice(1);
history.replaceState(null,'','/invite.html');
function refresh(){
 const value=field.value.trim().split('#').pop();
 if(valid(value))field.value=value;
 button.disabled=!valid(value);
 note.textContent=button.disabled?'Paste your invitation code or the full link above.':'Ready to join in this browser.';
 try{
  if(button.disabled)sessionStorage.removeItem('guest');
  else sessionStorage.setItem('guest',value);
 }catch{}
}
field.value=supplied;
try{if(!supplied)field.value=sessionStorage.getItem('guest')||''}catch{}
field.oninput=refresh;
refresh();
document.querySelector('form').onsubmit=()=>{
 button.disabled=true;
 try{sessionStorage.removeItem('guest')}catch{}
};

const invite=location.hash.slice(1);
history.replaceState(null,'','/invite.html');
if(/^[\w-]{32}$/.test(invite)){
 document.querySelector('input').value=invite;
 document.querySelector('button').disabled=false;
 document.querySelector('form').onsubmit=()=>{document.querySelector('button').disabled=true};
}else document.querySelector('#note').textContent='Open the full invitation from your host.';

(() => {
  'use strict';

  // Sign-in only needs the outcome of the provider callback. Strip its fields from both
  // the displayed URL and any return destination before writing browser history or storage.
  const callbackFields = new Set(['code', 'token', 'token_hash', 'access_token', 'refresh_token', 'id_token',
    'provider_token', 'provider_refresh_token', 'error', 'error_code', 'error_description']);
  const callbackKeys = (params, nested = false) => [...new Set(params.keys())].filter(key =>
    callbackFields.has(key.toLowerCase()) || (nested && key.toLowerCase() === 'next'));
  const linkQuery = new URLSearchParams(location.search);
  const fragment = new URLSearchParams((location.hash || '').slice(1));
  // A sign-in with Google that did not end in a session comes back with the server's own marker, never the provider's
  // fields, so it is read first and cannot be taken for an expired or a confirmed email link.
  const googleReturn = new Map([['failed', 'googleFailed'], ['cancelled', 'googleCancelled'], ['unavailable', 'googleUnavailable'], ['rate', 'rate']]).get(linkQuery.get('google')) || null;
  const arrival = googleReturn || ([linkQuery, fragment].some(p => p.has('error') || p.has('error_code')) ? 'linkExpired'
    : linkQuery.has('code') || fragment.has('access_token') && fragment.get('type') === 'signup' ? 'confirmed' : null);
  const linkKeys = [...callbackKeys(linkQuery), ...(linkQuery.has('google') ? ['google'] : [])];
  const rawNext = linkQuery.get('next');
  const explicit = rawNext && safeReturnPath(rawNext);
  const returnPath = explicit && withoutCode(explicit);
  const replaceNext = returnPath !== rawNext || linkQuery.getAll('next').length > 1;
  const dropHash = callbackKeys(fragment).length || (arrival && location.hash === '#signupForm');
  if (linkKeys.length || replaceNext || dropHash) {
    linkKeys.forEach(key => linkQuery.delete(key));
    if (replaceNext) linkQuery.set('next', returnPath);
    const query = linkQuery.toString();
    history.replaceState(null, '', location.pathname + (query ? '?' + query : '') + (dropHash ? '' : location.hash));
  }

  // Bytes of UTF-8 the auth provider counts (it accepts at most 72): accents take two, most emoji four.
  const utf8Bytes=value=>{let n=0;for(const ch of value){const c=ch.codePointAt(0);n+=c<0x80?1:c<0x800?2:c<0x10000?3:4;}return n;};

  function safeReturnPath(value) {
    if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return '/dashboard.html';
    if (value.includes('\\') || /[\u0000-\u001f\u007f]/.test(value)) return '/dashboard.html';
    try {
      const parsed = new URL(value, location.origin);
      // Dot segments ('/.//host', '/x/..//host') normalise into '//host', which location.assign reads as another site.
      if (parsed.origin !== location.origin || parsed.pathname.startsWith('//')) return '/dashboard.html';
      for (const key of callbackKeys(parsed.searchParams, true)) parsed.searchParams.delete(key);
      const hash = new URLSearchParams(parsed.hash.slice(1));
      if (callbackKeys(hash, true).length) parsed.hash = '';
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return '/dashboard.html';
    }
  }

  // A scan or a protected page opens sign-in with ?next=. People often detour first (password recovery, or a new
  // account's confirmation email) and come back to sign-in without it, so this device remembers the return for a while.
  // A check-in's one-minute code is not remembered: coming back later, the check-in page shows the person's own
  // confirmation or asks for the screen code, so nobody is checked in by someone else's abandoned scan.
  const RETURN_KEY = 'nodal.returnTo', RETURN_TTL = 30 * 60000;
  const storage = (() => { try { return globalThis.localStorage || null; } catch { return null; } })();
  function withoutCode(path) {
    const url = new URL(path, location.origin);
    // The only use of c is FIIU check-in, including its short links and older aliases.
    if (url.searchParams.has('c')) url.searchParams.delete('c');
    return `${url.pathname}${url.search}${url.hash}`;
  }
  const forgetReturn = () => { try { storage?.removeItem(RETURN_KEY); } catch { /* storage blocked */ } };
  const remember = (path, at) => {
    try { storage?.setItem(RETURN_KEY, JSON.stringify({ path, at })); } catch { /* storage blocked */ }
  };
  const remembered = () => {
    try {
      const raw = storage?.getItem(RETURN_KEY);
      if (!raw) return null;
      const saved = JSON.parse(raw), age = Date.now() - Number(saved?.at);
      if (typeof saved?.path !== 'string' || !Number.isFinite(age) || age < 0 || age >= RETURN_TTL) {
        forgetReturn();
        return null;
      }
      const path = withoutCode(safeReturnPath(saved.path));
      if (path !== saved.path) remember(path, saved.at);
      return path;
    } catch { forgetReturn(); return null; }
  };
  if (returnPath) remember(returnPath, Date.now());
  // Without a destination, a sign-in opens the member console.
  const safeNext = explicit || remembered() || '/dashboard.html';

  // These messages belong to authentication only; the public homepage dictionary
  // and its cache version do not need to change with form feedback.
  const messages = {
    email:['Enter a valid email address.','Escribe un correo electrónico válido.','Digite um e-mail válido.'],
    name:['Enter your name using at least 2 characters.','Escribe tu nombre con al menos 2 caracteres.','Digite seu nome com pelo menos 2 caracteres.'],
    passwordRequired:['Enter your password.','Escribe tu contraseña.','Digite sua senha.'],
    passwordLength:['Use 8–72 characters for your password (fewer with accents or emoji).','Usa entre 8 y 72 caracteres en tu contraseña (menos con tildes o emojis).','Use entre 8 e 72 caracteres na sua senha (menos com acentos ou emojis).'],
    // The auth provider refuses a password that is short for its policy or known from leaks; the server says weak_password.
    weakPassword:['Choose a stronger password: make it longer and avoid common passwords.','Elige una contraseña más segura: que sea más larga y no una contraseña común.','Escolha uma senha mais forte: mais longa e que não seja uma senha comum.'],
    invalidCredentials:['Email or password is incorrect.','Correo o contraseña incorrectos.','E-mail ou senha incorretos.'],
    confirmEmail:["Confirm your email before signing in. Didn't get the email? Check spam, or use Create account again with the same email and password to get a new link.",'Confirma tu correo antes de iniciar sesión. ¿No te llegó? Revisa el spam o vuelve a usar Crear cuenta con el mismo correo y contraseña para recibir otro enlace.','Confirme seu e-mail antes de entrar. Não recebeu? Confira o spam ou use Criar conta de novo com o mesmo e-mail e senha para receber outro link.'],
    // A signup confirmation link lands here (see the top of this file): the account is confirmed, so the person signs in.
    confirmed:['Email confirmed. Sign in to continue.','Correo confirmado. Inicia sesión para continuar.','E-mail confirmado. Entre para continuar.'],
    linkExpired:['This link expired or was already used. Try signing in. If we ask you to confirm your email, use Create account again with the same email and password to get a new link.','Este enlace venció o ya se usó. Intenta iniciar sesión; si te pedimos confirmar tu correo, vuelve a usar Crear cuenta con el mismo correo y contraseña para recibir otro.','Este link expirou ou já foi usado. Tente entrar; se pedirmos para confirmar seu e-mail, use Criar conta de novo com o mesmo e-mail e senha para receber outro.'],
    confirmation:['Check your email and confirm your account. If you already confirmed it, sign in.','Revisa tu correo y confirma tu cuenta. Si ya la confirmaste, inicia sesión.','Confira seu e-mail e confirme sua conta. Se já confirmou, entre.'],
    // No account exists yet when the email could not be sent, so this never says to sign in.
    confirmationUnavailable:['We could not send the confirmation email right now. Try again in a few minutes.','No pudimos enviar el correo de confirmación en este momento. Inténtalo de nuevo en unos minutos.','Não foi possível enviar o e-mail de confirmação agora. Tente novamente em alguns minutos.'],
    rate:['Too many attempts. Wait a few minutes and try again.','Demasiados intentos. Espera unos minutos e inténtalo de nuevo.','Muitas tentativas. Aguarde alguns minutos e tente novamente.'],
    forbidden:['Reload this page and try again.','Recarga esta página e inténtalo de nuevo.','Recarregue esta página e tente novamente.'],
    signupFailure:['We could not create the account. If you already confirmed your email, sign in.','No pudimos crear la cuenta. Si ya confirmaste tu correo, inicia sesión.','Não foi possível criar a conta. Se já confirmou seu e-mail, entre.'],
    unavailable:['Sign-in is temporarily unavailable. Please try again.','El inicio de sesión no está disponible temporalmente. Inténtalo de nuevo.','O acesso está temporariamente indisponível. Tente novamente.'],
    connection:['Connection interrupted. Check your connection and try again.','Conexión interrumpida. Comprueba tu conexión e inténtalo de nuevo.','Conexão interrompida. Verifique sua conexão e tente novamente.'],
    timeout:['The request took too long. Check your connection and try again.','La solicitud tardó demasiado. Comprueba tu conexión e inténtalo de nuevo.','A solicitação demorou demais. Verifique sua conexão e tente novamente.'],
    signIn:['Sign in','Entrar','Entrar'],
    create:['Create account','Crear cuenta','Criar conta'],
    signingIn:['Signing in…','Entrando…','Entrando…'],
    creating:['Creating account…','Creando cuenta…','Criando conta…'],
    forms:['Sign-in forms','Formularios de acceso','Formulários de acesso'],
    showPassword:['Show password','Mostrar contraseña','Mostrar senha'],
    googleFailed:['Sign-in with Google could not be completed. Try again, or sign in with your email and password.','No se pudo completar el acceso con Google. Inténtalo de nuevo o entra con tu correo y contraseña.','Não foi possível concluir o acesso com o Google. Tente novamente ou entre com seu e-mail e senha.'],
    googleCancelled:['Sign-in with Google was cancelled.','Se canceló el acceso con Google.','O acesso com o Google foi cancelado.'],
    googleUnavailable:['Sign-in with Google is temporarily unavailable. Try again in a few minutes, or sign in with your email and password.','El acceso con Google no está disponible temporalmente. Inténtalo de nuevo en unos minutos o entra con tu correo y contraseña.','O acesso com o Google está temporariamente indisponível. Tente novamente em alguns minutos ou entre com seu e-mail e senha.'],
  };
  const t = key => messages[key][({en:0,es:1,pt:2})[window.nodalI18n?.lang]??0];
  const $ = id => document.getElementById(id);
  const feedback = new Map(), forms = [], eyes = [];
  /* "Continue with Google" is in the page only when the server offers it. It leaves with where this sign-in was going,
     without a check-in's one-minute code (the trip through Google is a detour like any other), and the page language. */
  const googleLinks = ['loginGoogle', 'signupGoogle'].map($).filter(Boolean);
  const googleAddress = () => '/api/auth/google?next=' + encodeURIComponent(returnPath || remembered() || '/dashboard.html') + '&lang=' + (window.nodalI18n?.lang || 'en');
  // A sign-in that succeeds lands on its destination, not here: the return remembered on this device has done its work.
  // One that fails is sent back by the server with next= in the address (it keeps the destination in the flow's own
  // cookie), and that is remembered again.
  googleLinks.forEach(link => link.addEventListener('click', forgetReturn));
  // login.html names the region around both forms in English; like the submit labels, its name follows the page language here.
  const region = {node:document.querySelector('.auth-grid'),label:'forms'};
  const nameRegion = () => region.node?.setAttribute('aria-label',t(region.label));
  const render = () => {
    nameRegion();
    document.title = t($('signupForm').hidden ? 'signIn' : 'create') + ' · NODAL';
    feedback.forEach((key,node)=>{node.textContent=t(key);});
    forms.forEach(state=>{state.submit.textContent=t(state.busy?state.pendingLabel:state.label);});
    eyes.forEach(eye=>eye.button.setAttribute('aria-label',t(eye.label)));
    googleLinks.forEach(link=>{link.href=googleAddress();});
  };
  // Good news reads as good news, not in the red error box.
  const okKeys = new Set(['confirmation','confirmed']);
  const show = (node,key,input) => {
    feedback.set(node,key);node.textContent=t(key);node.hidden=false;node.classList.toggle('is-ok',okKeys.has(key));
    if(input){input.setAttribute('aria-invalid','true');input.focus();}
  };
  // The status line is hidden while a request is sent, and a live region that reappears may not be announced. An answer
  // about one field is read with that field (focus goes there, and the line describes it); any other answer also
  // describes the button, where focus returns, until the next try.
  const tell = (state,key) => {show(state.error,key);state.submit.setAttribute('aria-describedby',state.error.id);};
  const clear = state => {
    feedback.delete(state.error);state.error.textContent='';state.error.hidden=true;
    state.inputs.forEach(input=>input.removeAttribute('aria-invalid'));state.submit.removeAttribute('aria-describedby');
  };
  const setBusy = (state,value) => {
    state.busy=value;state.submit.disabled=value;state.form.setAttribute('aria-busy',String(value));render();
  };
  function errorKey(status,detail,signup,code){
    if(/confirm your email before signing in/i.test(detail))return 'confirmEmail';
    if(/confirmation email is temporarily unavailable/i.test(detail))return 'confirmationUnavailable';
    if(status===429)return 'rate';
    if(status===403)return 'forbidden';
    if(/full name is required/i.test(detail))return 'name';
    if(/valid email is required/i.test(detail))return 'email';
    if(/password must be/i.test(detail))return 'passwordLength';
    if(code==='weak_password'||/password is too weak/i.test(detail))return 'weakPassword';
    if(!signup&&[400,401,422].includes(status))return 'invalidCredentials';
    return signup?'signupFailure':'unavailable';
  }
  async function post(path,body,signup){
    let res,data;
    try{
      // Safari before 16 (every iOS 15 browser) has no AbortSignal.timeout; there the request simply runs without the time limit.
      const signal=typeof AbortSignal!=='undefined'&&typeof AbortSignal.timeout==='function'?AbortSignal.timeout(45000):undefined;
      res=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),...(signal?{signal}:{})});
      try{data=await res.json();}
      catch(error){
        // Error pages can be HTML; their HTTP status still identifies the failure.
        // An unreadable success body cannot confirm authentication.
        if(res.ok)throw error;
        data={};
      }
    }catch(error){throw {key:['AbortError','TimeoutError'].includes(error.name)?'timeout':'connection'};}
    if(!res.ok)throw {key:errorKey(res.status,String(data?.error||''),signup,data?.code)};
    if(!data?.requiresEmailConfirmation&&!data?.user)throw {key:signup?'signupFailure':'unavailable'};
    return data;
  }
  function setup(signup){
    const prefix=signup?'signup':'login',form=$(prefix+'Form');if(!form)return;
    const email=$(prefix+'Email'),password=$(prefix+'Password'),name=signup?$('signupName'):null;
    const state={form,error:$(prefix+'Error'),submit:form.querySelector('button[type="submit"]'),inputs:[email,password,...(name?[name]:[])],busy:false,label:signup?'create':'signIn',pendingLabel:signup?'creating':'signingIn'};
    forms.push(state);
    form.addEventListener('submit',async event=>{
      event.preventDefault();if(state.busy)return;clear(state);
      // What was typed goes back behind dots before it is sent, so it is not left readable on the screen.
      eyes.forEach(eye=>eye.show(false));
      if(signup&&name.value.trim().length<2){show(state.error,'name',name);return;}
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())){show(state.error,'email',email);return;}
      // Existing account passwords must not be rejected by a new signup policy.
      if(!password.value){show(state.error,signup?'passwordLength':'passwordRequired',password);return;}
      // The auth provider accepts at most 72 bytes of UTF-8 (bcrypt); accents and emoji take two to four each.
      if(signup&&(password.value.length<8||utf8Bytes(password.value)>72)){show(state.error,'passwordLength',password);return;}
      // A second tap right after the email went out would only hit the provider's resend cooldown; after a minute it resends.
      const sent=state.sent;if(signup&&sent&&sent.email===email.value.trim().toLowerCase()&&Date.now()-sent.at<60000){tell(state,'confirmation');return;}
      setBusy(state,true);let redirecting=false,field=null;
      try{
        const body = {email:email.value.trim(), password:password.value};
        if (signup) {
          body.fullName = name.value.trim();
          body.language = window.nodalI18n?.lang || 'en';
        }
        const data=await post('/api/auth/'+(signup?'signup':'login'),body,signup);
        if(signup&&data.requiresEmailConfirmation){
          state.sent={email:email.value.trim().toLowerCase(),at:Date.now()};const le=$('loginEmail');if(le&&!le.value)le.value=email.value.trim();
          tell(state,'confirmation');return;
        }
        redirecting=true;forgetReturn();location.assign(safeNext);
      }catch(error){
        const key=error.key||'connection';
        // A refusal about one field sends the person back to it; a wrong password is selected, ready to retype.
        field=({invalidCredentials:password,passwordLength:password,weakPassword:password,email,name})[key]||null;
        if(field)show(state.error,key,field);else tell(state,key);if(key==='invalidCredentials')password.select();
      }
      finally{
        if(!redirecting){
          setBusy(state,false);
          // The button was disabled while sending, which drops focus to the page; give it back unless the person moved on.
          if(!field&&(!document.activeElement||document.activeElement===document.body))state.submit.focus();
        }
      }
    });
    state.submit.disabled=false;
  }
  // The eye in a password field shows what was typed. Its name stays "Show password"; aria-pressed says whether it is on.
  function eye(prefix){
    const button=$(prefix+'PasswordToggle'),input=$(prefix+'Password');if(!button||!input)return;
    const show=on=>{input.type=on?'text':'password';button.setAttribute('aria-pressed',String(on));};
    button.addEventListener('click',()=>show(input.type==='password'));eyes.push({button,show,label:'showPassword'});
  }
  eye('login');eye('signup');
  setup(false);setup(true);window.nodalI18n?.onChange(render);
  function selectForm(signup, focus) {
    $('loginForm').hidden = signup;
    $('signupForm').hidden = !signup;
    render();
    if (focus) {
      const email = $(signup ? 'signupEmail' : 'loginEmail');
      if (!email.value) email.value = $(signup ? 'loginEmail' : 'signupEmail').value.trim();
      $(signup ? 'signupName' : 'loginEmail').focus();
    }
  }
  $('paymentNext').hidden = new URL(safeNext, location.origin).pathname !== '/payments.html';
  selectForm(!arrival && location.hash === '#signupForm', false);
  // Native fragment links keep the destination and support Back and Forward.
  window.addEventListener('hashchange', () => selectForm(location.hash === '#signupForm', true));
  if(arrival&&$('loginError')){show($('loginError'),arrival);$('loginEmail')?.focus();}
})();

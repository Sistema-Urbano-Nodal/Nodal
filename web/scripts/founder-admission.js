(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const panel = byId('founderAdmission'), desk = byId('founderAdmissionsDesk');
  if (!panel && !desk) return;
  const words = {
    invitation:['Your invitation','Tu invitación','Seu convite'],
    retry:['Try again','Volver a intentar','Tentar novamente'],
    verifyExisting:['Check your invitation or contact the NODAL team.','Verifica tu invitación o contacta al equipo de NODAL.','Verifique seu convite ou entre em contato com a equipe NODAL.'],
    verify:['Verify my invitation','Verificar mi invitación','Verificar meu convite'],
    code:['Invitation code (leave blank to check your account email)','Código de invitación (déjalo en blanco para verificar el correo de tu cuenta)','Código de convite (deixe em branco para verificar o e-mail da sua conta)'],
    apply:['Apply to the founding group','Postula al grupo fundador','Candidate-se ao grupo fundador'],
    reason:['Why would you like to take part?','¿Por qué quieres participar?','Por que você quer participar?'],
    send:['Send application','Enviar postulación','Enviar candidatura'],
    pending:['Your application is under review.','Tu postulación está en revisión.','Sua candidatura está em análise.'],
    approved:['Your application was approved. Verify your invited account email or enter your invitation code.','Tu postulación fue aprobada. Verifica el correo invitado o introduce tu código de invitación.','Sua candidatura foi aprovada. Verifique o e-mail convidado ou informe seu código de convite.'],
    declined:['Your application was not selected for this group.','Tu postulación no fue seleccionada para este grupo.','Sua candidatura não foi selecionada para este grupo.'],
    eligible:['Invitation verified.','Invitación verificada.','Convite verificado.'],
    active:['Your 2027 Founder Membership is active.','Tu membresía Fundador 2027 está activa.','Sua membresia Fundador 2027 está ativa.'],
    signIn:['Sign in again to continue.','Vuelve a iniciar sesión para continuar.','Entre novamente para continuar.'],
    invalid:['We could not verify an invitation for this account or code.','No encontramos una invitación válida para esta cuenta o código.','Não encontramos um convite válido para esta conta ou código.'],
    expired:['Applications closed on 11 January 2027.','Las postulaciones cerraron el 11 de enero de 2027.','As candidaturas encerraram em 11 de janeiro de 2027.'],
    error:['We could not complete this request. Please try again.','No pudimos completar la solicitud. Vuelve a intentarlo.','Não foi possível concluir a solicitação. Tente novamente.'],
    admin:['Founder applications and invitations','Postulaciones e invitaciones al grupo fundador','Candidaturas e convites ao grupo fundador'],
    email:['Invited email address','Correo invitado','E-mail convidado'],
    invite:['Create invitation','Crear invitación','Criar convite'],
    refresh:['Refresh applications','Actualizar postulaciones','Atualizar candidaturas'],
    empty:['No applications awaiting review.','No hay postulaciones pendientes.','Nenhuma candidatura pendente.'],
    approve:['Approve','Aprobar','Aprovar'], decline:['Decline','Rechazar','Recusar'],
    issued:['Share this one-time code with the invitee','Comparte este código de un solo uso con la persona invitada','Compartilhe este código de uso único com a pessoa convidada'],
    done:['Application reviewed.','Postulación revisada.','Candidatura analisada.'],
    conflict:['This invitation or application already exists or has been reviewed. Refresh the list.','La invitación o postulación ya existe o ya fue revisada. Actualiza la lista.','O convite ou candidatura já existe ou já foi analisado. Atualize a lista.'],
  };
  const t = key => words[key][({es:1,pt:2})[window.nodalI18n?.lang || document.documentElement.lang] || 0];
  const url = desk ? '/api/admin/membership/admissions' : '/api/membership/admission';
  const root = desk || panel, status = root.querySelector('[role="status"]');
  let message = '', code = '', list = [], current = {}, busy = false, loadFailed = false;
  let focusApplication = panel && new URLSearchParams(window.location.search).get('apply') === '1';

  function render() {
    for (const item of root.querySelectorAll('[data-admission-label]')) item.textContent = t(item.dataset.admissionLabel);
    if (panel) {
      const canApply = current.open && !current.eligible && !current.activeMembership;
      byId('verifyInvitation').hidden = !canApply;
      byId('apply').hidden = !canApply || Boolean(current.application);
      byId('founderApplyLink').hidden = byId('apply').hidden;
      byId('retryAdmission').hidden = !loadFailed;
    } else {
      byId('issueInvitation').hidden = !current.open;
      const queue = byId('admissionQueue');
      queue.replaceChildren();
      for (const row of list) {
        const li = document.createElement('li'), who = document.createElement('strong'), detail = document.createElement('p');
        who.textContent = row.email;
        detail.textContent = row.reason;
        li.append(who,detail);
        if (current.open) for (const action of ['approve','decline']) {
          const button = document.createElement('button');
          button.type = 'button'; button.className = 'admin-button'; button.textContent = t(action);
          button.addEventListener('click', () => update({action,id:row.id}));
          li.append(button);
        }
        queue.append(li);
      }
    }
    for (const button of root.querySelectorAll('button')) button.disabled = busy;
    let state = message;
    if (!state && current.activeMembership) state = 'active';
    if (!state && current.open === false) state = 'expired';
    if (!state && panel) state = current.eligible ? 'eligible' : current.application;
    if (!state && desk && current.open && !list.length) state = 'empty';
    status.textContent = state ? t(state) + (code ? ' · ' + code : '') : '';
  }
  async function request(body) {
    const options = {credentials:'same-origin',headers:{Accept:'application/json'}};
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      options.signal = AbortSignal.timeout(30000);
    }
    if (body) {
      options.method='POST';
      options.headers['Content-Type']='application/json';
      options.body=JSON.stringify(body);
    }
    const response = await fetch(url,options);
    if (response.status === 401) {
      const applying = body?.action === 'apply' || new URLSearchParams(window.location.search).get('apply') === '1';
      const next = desk ? '/admin.html#founders' : applying ? '/payments.html?apply=1' : '/payments.html';
      window.location.assign('/login.html?next=' + encodeURIComponent(next));
      throw new Error('signIn');
    }
    const result = await response.json();
    if (!response.ok) {
      const errors = {offer_ended:'expired',membership_active:'active',admission_conflict:'conflict',verify_invitation:'verifyExisting',invitation_invalid:'invalid'};
      throw new Error(errors[result.code] || 'error');
    }
    return result;
  }
  function publishAdmission() {
    window.nodalFounderAdmission = {eligible:current.eligible === true,activeMembership:current.activeMembership === true};
    window.dispatchEvent(new Event('nodal-founder-admission'));
  }
  async function refresh() {
    current = await request();
    loadFailed = false;
    if (desk) list = current.applications;
    else publishAdmission();
  }
  async function update(body) {
    if (busy) return;
    busy = true; message = ''; code = ''; render();
    try {
      if (body) {
        const result = await request(body);
        if (result.code) {message='issued';code=result.email+' · '+result.code;}
        else if (desk) message='done';
        if (panel && result.eligible) byId('invitationCode').value='';
      }
      try { await refresh(); }
      catch (error) {loadFailed=true; if (!code) throw error;}
    } catch (error) {
      message=Object.prototype.hasOwnProperty.call(words,error.message) ? error.message : 'error';
      if (message==='expired') current.open=false;
      if (panel && message==='active') {
        current = {activeMembership:true};
        byId('invitationCode').value='';
        byId('applicationReason').value='';
        publishAdmission();
      }
    } finally {
      busy=false;
      render();
      if (focusApplication && current.open && !loadFailed) {
        focusApplication=false;
        if (!byId('apply').hidden) byId('applicationReason').focus();
      }
    }
  }
  if (panel) {
    window.addEventListener('pageshow',event=>{
      if (!event.persisted) return;
      // A different member may have signed in while this page was in the back/forward cache.
      current={};
      byId('invitationCode').value='';
      byId('applicationReason').value='';
      publishAdmission();
      if (busy) {window.location.reload();return;}
      update();
    });
    byId('verifyInvitation').addEventListener('submit',event=>{
      event.preventDefault(); update({action:'verify',code:byId('invitationCode').value});
    });
    byId('apply').addEventListener('submit',event=>{
      event.preventDefault(); update({action:'apply',reason:byId('applicationReason').value});
    });
    byId('retryAdmission').addEventListener('click',()=>update());
  } else {
    window.addEventListener('pageshow', event => {
      if (!event.persisted) return;
      // Do not redisplay an issued code or applicants' details from an old session.
      current = {}; list = []; message = ''; code = '';
      byId('invitedEmail').value = '';
      render();
      if (busy) {window.location.reload();return;}
      update();
    });
    byId('issueInvitation').addEventListener('submit',event=>{
      event.preventDefault(); update({action:'invite',email:byId('invitedEmail').value});
    });
    byId('refreshAdmissions').addEventListener('click',()=>update());
  }
  window.nodalI18n?.onChange(render);
  update();
})();

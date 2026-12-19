// Resume Blaster - Frontend Controller with Autopilot Batch Runner
document.addEventListener('DOMContentLoaded', () => {
  const API_BASE = window.location.protocol === 'file:' ? 'http://localhost:5000' : '';
  const workspaceTheme = document.getElementById('workspaceTheme');
  const workspace = document.querySelector('.app-layout');
  const logoutButton = document.getElementById('workspaceLogout');

  async function fetch(input, options) {
    const response = await window.fetch(input, options);
    if (response.status === 401 && new URL(response.url, location.href).pathname.startsWith('/api/')) {
      location.replace('/login');
    }
    return response;
  }

  logoutButton.addEventListener('click', async () => {
    logoutButton.disabled = true;
    try {
      const response = await fetch(API_BASE + '/api/auth/logout', { method: 'POST' });
      if (!response.ok) throw new Error('Sign-out failed.');
      location.replace('/login');
    } catch {
      logoutButton.disabled = false;
      showToast('Could not sign out. Try again.', 'error');
    }
  });
  fetch(API_BASE + '/api/auth/session')
    .then(response => response.json())
    .then(session => { logoutButton.hidden = !(session.enabled && session.email); })
    .catch(() => {});

  function applyWorkspaceTheme(theme) {
    const selected = [...workspaceTheme.options].some(option => option.value === theme) ? theme : 'cobalt';
    workspace.dataset.theme = selected;
    workspaceTheme.value = selected;
  }
  try {
    applyWorkspaceTheme(localStorage.getItem('resumeBlasterTheme'));
  } catch {
    applyWorkspaceTheme('cobalt');
  }
  workspaceTheme.addEventListener('change', () => {
    applyWorkspaceTheme(workspaceTheme.value);
    try {
      localStorage.setItem('resumeBlasterTheme', workspaceTheme.value);
    } catch {
      // Keep the current theme when browser storage is unavailable.
    }
  });

  const senderList = document.getElementById('autoSenderListContainer');
  const senderDialog = document.getElementById('senderDialog');
  const senderForm = document.getElementById('senderForm');
  const senderEmail = document.getElementById('senderAccountEmail');
  const senderPassword = document.getElementById('senderAccountPassword');
  const senderLimit = document.getElementById('senderAccountLimit');
  const senderSave = document.getElementById('senderSaveBtn');
  const senderCancel = document.getElementById('senderCancelBtn');
  const senderError = document.getElementById('senderFormError');
  const senderRemoveDialog = document.getElementById('senderRemoveDialog');
  const senderRemoveConfirm = document.getElementById('senderRemoveConfirm');
  const senderRemoveCancel = document.getElementById('senderRemoveCancel');
  let removalTarget = null;
  let editedSender = null;
  let senderRows = [];
  let senderSettings = { defaultLimit: 100, maxLimit: 150 };

  function openSenderDialog(account = null) {
    editedSender = account;
    senderForm.reset();
    senderError.textContent = '';
    senderEmail.value = account?.user || '';
    senderEmail.readOnly = Boolean(account);
    senderPassword.required = !account;
    document.getElementById('senderPasswordRow').hidden = Boolean(account);
    senderLimit.value = account?.limit || senderSettings.defaultLimit;
    senderLimit.max = senderSettings.maxLimit;
    document.getElementById('senderDialogTitle').textContent = account ? 'Edit daily limit' : 'Add sender';
    document.getElementById('senderDialogIntro').textContent = account
      ? 'Set how many emails this account can send per day.'
      : 'Connect a Gmail or Google Workspace account.';
    senderSave.textContent = account ? 'Save limit' : 'Verify and add';
    senderDialog.showModal();
    (account ? senderLimit : senderEmail).focus();
  }

  function renderSenders(accounts, capacity) {
    senderRows = accounts;
    renderBounceMailboxes(accounts);
    const active = accounts.filter(account => account.active);
    window.__activeSenderAccounts = active.map(account => account.user);
    document.getElementById('autoSenderCountBadge').textContent =
      `${active.length} active · ${capacity.toLocaleString()} emails / day`;
    const signature = JSON.stringify(accounts);
    if (senderList.dataset.accounts === signature) return;
    senderList.dataset.accounts = signature;
    senderList.replaceChildren();
    if (!accounts.length) senderList.textContent = 'Connect a sender to start a campaign.';
    for (const account of accounts) {
      const row = document.createElement('div');
      row.className = 'sender-account-row';
      const identity = document.createElement('div');
      identity.className = 'sender-account-identity';
      const address = document.createElement('strong');
      address.textContent = account.user;
      const quota = document.createElement('span');
      quota.textContent = account.active
        ? `${account.sentToday} / ${account.limit}${account.status === 'gmail-limited' ? ' · Gmail limit' : account.status === 'capped' ? ' · Limit reached' : ' sent today'}`
        : 'Inactive';
      identity.append(address, quota);
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'btn-subtle';
      edit.textContent = 'Edit limit';
      edit.setAttribute('aria-label', 'Edit daily limit for ' + account.user);
      edit.addEventListener('click', () => openSenderDialog(account));
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn-remove-sender';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', 'Remove sender ' + account.user);
      remove.addEventListener('click', () => {
        removalTarget = account;
        document.getElementById('senderRemoveError').textContent = '';
        document.getElementById('senderRemoveDescription').textContent =
          `Disconnect ${account.user} and delete its stored app password? You can connect it again with a password later.`;
        senderRemoveDialog.showModal();
        senderRemoveCancel.focus();
      });
      const actions = document.createElement('div');
      actions.className = 'sender-account-actions';
      actions.append(edit, remove);
      row.append(identity, actions);
      senderList.append(row);
    }
  }

  document.getElementById('addSenderBtn').addEventListener('click', () => openSenderDialog());
  senderCancel.addEventListener('click', () => senderDialog.close());
  senderDialog.addEventListener('close', () => { senderPassword.value = ''; });
  senderDialog.addEventListener('cancel', event => { if (senderSave.disabled) event.preventDefault(); });
  senderForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (senderSave.disabled) return;
    const editing = editedSender;
    const dailyLimit = senderLimit.valueAsNumber;
    const payload = editing ? { dailyLimit } : { email: senderEmail.value, appPassword: senderPassword.value, dailyLimit };
    senderSave.disabled = senderCancel.disabled = true;
    senderError.textContent = '';
    senderSave.textContent = editing ? 'Saving…' : 'Verifying…';
    try {
      const response = await fetch(API_BASE + '/api/senders' + (editing ? '/' + encodeURIComponent(editing.id) : ''), {
        method: editing ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not save the sender.');
      senderSettings = result;
      renderSenders(result.accounts, result.capacity);
      senderDialog.close();
      pollAutonomousStatus();
      verifySmtpConnection();
      showToast(editing ? 'Daily limit updated.' : 'Gmail sender connected.', 'success');
    } catch (error) {
      senderError.textContent = error.message;
    } finally {
      senderSave.disabled = senderCancel.disabled = false;
      senderSave.textContent = editing ? 'Save limit' : 'Verify and add';
    }
  });
  senderRemoveCancel.addEventListener('click', () => senderRemoveDialog.close());
  senderRemoveDialog.addEventListener('cancel', event => { if (senderRemoveConfirm.disabled) event.preventDefault(); });
  document.getElementById('senderRemoveForm').addEventListener('submit', async event => {
    event.preventDefault();
    if (!removalTarget || senderRemoveConfirm.disabled) return;
    const target = removalTarget;
    const error = document.getElementById('senderRemoveError');
    error.textContent = '';
    senderRemoveConfirm.disabled = senderRemoveCancel.disabled = true;
    try {
      const response = await fetch(API_BASE + '/api/senders/' + encodeURIComponent(target.id), { method: 'DELETE' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not remove the sender.');
      senderSettings = result;
      renderSenders(result.accounts, result.capacity);
      senderRemoveDialog.close();
      pollAutonomousStatus();
      verifySmtpConnection();
      showToast('Sender disconnected and stored password removed.', 'success');
    } catch (err) {
      error.textContent = err.message;
    } finally {
      senderRemoveConfirm.disabled = senderRemoveCancel.disabled = false;
    }
  });
  fetch(API_BASE + '/api/senders').then(response => response.json()).then(result => {
    if (!Array.isArray(result.accounts)) return;
    senderSettings = result;
    renderSenders(result.accounts, result.capacity);
  }).catch(() => {
    document.getElementById('autoSenderCountBadge').textContent = 'Could not load senders.';
  });

  // State
  let resumeFile = null;
  let hasPreloadedResume = false;
  let allContacts = [];
  let filteredContacts = [];
  let sentEmailsSet = new Set();
  let selectedContactEmails = new Set();
  let historyMap = new Map();
  let currentStatusFilter = 'pending';
  let lastHistoryRevision = null;
  let historyRequest = 0;
  let currentResults = [];
  let activeTab = 'extractedTab';
  let campaignPollInterval = null;

  // DOM Elements - Header & SMTP
  const smtpStatusBadge = document.getElementById('smtpStatusBadge');
  const recheckSmtpBtn = document.getElementById('recheckSmtpBtn');

  // DOM Elements - Form Fields
  const senderNameInput = document.getElementById('senderName');
  const emailSubjectInput = document.getElementById('emailSubject');
  const emailMessageInput = document.getElementById('emailMessage');

  // DOM Elements - Autopilot Controls
  const batchSizeInput = document.getElementById('batchSizeInput');
  const pauseMinutesInput = document.getElementById('pauseMinutesInput');
  const startCampaignBtn = document.getElementById('startCampaignBtn');
  const campaignBtnLabel = document.getElementById('campaignBtnLabel');
  const autopilotDeck = document.getElementById('autopilotDeck');
  const autopilotStatusBadge = document.getElementById('autopilotStatusBadge');
  const autopilotStatusText = document.getElementById('autopilotStatusText');
  const pauseCampaignBtn = document.getElementById('pauseCampaignBtn');
  const resumeCampaignBtn = document.getElementById('resumeCampaignBtn');
  const stopCampaignBtn = document.getElementById('stopCampaignBtn');
  const countdownContainer = document.getElementById('countdownContainer');
  const countdownTimer = document.getElementById('countdownTimer');
  const countdownSubText = document.getElementById('countdownSubText');
  const metricSent = document.getElementById('metricSent');
  const metricRemaining = document.getElementById('metricRemaining');
  const metricSkipped = document.getElementById('metricSkipped');
  const metricFailed = document.getElementById('metricFailed');

  // DOM Elements - Dry Run & RFC 5321 Validation Radar
  const autoDryRunCheckbox = document.getElementById('autoDryRunCheckbox');
  const manualDryRunCheckbox = document.getElementById('manualDryRunCheckbox');
  const refreshValidationStatsBtn = document.getElementById('refreshValidationStatsBtn');
  const vstatValid = document.getElementById('vstatValid');
  const vstatInvalid = document.getElementById('vstatInvalid');
  const vstatSuppressed = document.getElementById('vstatSuppressed');
  const vstatPending = document.getElementById('vstatPending');
  const vstatTempFail = document.getElementById('vstatTempFail');

  // DOM Elements - Resume Dropzone
  const resumeDropzone = document.getElementById('resumeDropzone');
  const resumeFileInput = document.getElementById('resumeFileInput');
  const browseResumeBtn = document.getElementById('browseResumeBtn');
  const dropzoneEmpty = document.getElementById('dropzoneEmpty');
  const dropzoneFilled = document.getElementById('dropzoneFilled');
  const fileNameDisplay = document.getElementById('fileNameDisplay');
  const fileSizeDisplay = document.getElementById('fileSizeDisplay');
  const removeFileBtn = document.getElementById('removeFileBtn');

  // DOM Elements - Tabs
  const tabBtns = document.querySelectorAll('.tab-btn');
  const tabContents = document.querySelectorAll('.tab-content');

  // DOM Elements - Extracted Contacts Table
  const contactSearchInput = document.getElementById('contactSearchInput');
  const contactsTableBody = document.getElementById('contactsTableBody');
  const masterCheckbox = document.getElementById('masterCheckbox');
  const savedCountBadge = document.getElementById('savedCountBadge');
  const selectedContactCount = document.getElementById('selectedContactCount');
  const selectFirst10Btn = document.getElementById('selectFirst10Btn');
  const selectFirst50Btn = document.getElementById('selectFirst50Btn');
  const selectFirst100Btn = document.getElementById('selectFirst100Btn');
  const selectAllFilteredBtn = document.getElementById('selectAllFilteredBtn');
  const clearSelectionBtn = document.getElementById('clearSelectionBtn');
  const transferToManualBtn = document.getElementById('transferToManualBtn');

  // DOM Elements - Manual Textarea
  const manualEmails = document.getElementById('manualEmails');
  const manualDetectedCount = document.getElementById('manualDetectedCount');
  const cleanManualBtn = document.getElementById('cleanManualBtn');
  const saveManualToDbBtn = document.getElementById('saveManualToDbBtn');

  // DOM Elements - HR PDF Dropzone
  const hrPdfDropzone = document.getElementById('hrPdfDropzone');
  const hrPdfInput = document.getElementById('hrPdfInput');
  const browseHrPdfBtn = document.getElementById('browseHrPdfBtn');
  const hrPdfDropEmpty = document.getElementById('hrPdfDropEmpty');
  const hrPdfDropFilled = document.getElementById('hrPdfDropFilled');
  const hrPdfNameDisplay = document.getElementById('hrPdfNameDisplay');
  const importStatusArea = document.getElementById('importStatusArea');
  const importStatusText = document.getElementById('importStatusText');

  // DOM Elements - Results Log & Stats
  const statSent = document.getElementById('statSent');
  const statFailed = document.getElementById('statFailed');
  const statTotal = document.getElementById('statTotal');
  const progressBarTrack = document.getElementById('progressBarTrack');
  const progressBarFill = document.getElementById('progressBarFill');
  const resultsLog = document.getElementById('resultsLog');
  const exportResultsBtn = document.getElementById('exportResultsBtn');
  const clearResultsBtn = document.getElementById('clearResultsBtn');
  const toast = document.getElementById('toast');

  // DOM Elements - Resume Auto-Extraction
  const resumeParsedBadge = document.getElementById('resumeParsedBadge');
  const parsedCandidateName = document.getElementById('parsedCandidateName');
  const parsedCandidateContact = document.getElementById('parsedCandidateContact');
  const parsedCandidateSkills = document.getElementById('parsedCandidateSkills');
  const reapplyDraftBtn = document.getElementById('reapplyDraftBtn');

  // DOM Elements - Source Document Vault
  const vaultTotalBadge = document.getElementById('vaultTotalBadge');
  const vaultTotalDelivered = document.getElementById('vaultTotalDelivered');
  const vaultTotalDocs = document.getElementById('vaultTotalDocs');
  const vaultSearchInput = document.getElementById('vaultSearchInput');
  const refreshVaultBtn = document.getElementById('refreshVaultBtn');
  const vaultListContainer = document.getElementById('vaultListContainer');

  // DOM Elements - Modular Cleanup Modal
  const cleanupModal = document.getElementById('cleanupModal');
  const cleanupClearContactsCheckbox = document.getElementById('cleanupClearContactsCheckbox');
  const cleanupClearResumeCheckbox = document.getElementById('cleanupClearResumeCheckbox');
  const cleanupDismissBtn = document.getElementById('cleanupDismissBtn');
  const cleanupConfirmBtn = document.getElementById('cleanupConfirmBtn');

  let hasPromptedCleanup = false;
  let cachedResumeDraft = null;
  let cachedVaultData = [];

  // Resume Quick Controls
  const uploadDifferentResumeBtn = document.getElementById('uploadDifferentResumeBtn');
  const changeResumeBtn = document.getElementById('changeResumeBtn');

  // Live Email Personalization Preview Elements
  const previewRecipient = document.getElementById('previewRecipient');
  const previewSubject = document.getElementById('previewSubject');
  const previewBody = document.getElementById('previewBody');
  const previewSampleTag = document.getElementById('previewSampleTag');

  // Step 2 Quick HR PDF Upload Banner
  const hrPdfQuickBanner = document.getElementById('hrPdfQuickBanner');
  const quickUploadHrPdfBtn = document.getElementById('quickUploadHrPdfBtn');
  const quickHrPdfInput = document.getElementById('quickHrPdfInput');
  const quickImportStatusArea = document.getElementById('quickImportStatusArea');
  const quickImportStatusText = document.getElementById('quickImportStatusText');

  const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

  // -------------------------------------------------------------
  // 1. SMTP Health Check
  // -------------------------------------------------------------
  async function verifySmtpConnection() {
    smtpStatusBadge.className = 'status-indicator checking';
    smtpStatusBadge.querySelector('.status-text').textContent = 'Connecting to Gmail SMTP...';

    try {
      const res = await fetch(`${API_BASE}/api/verify-smtp`);
      const data = await res.json();

      if (data.success) {
        smtpStatusBadge.className = 'status-indicator online';
        const label = data.summary || (data.accounts ? `${data.accounts.length}/${data.totalCount || 3} Senders Active` : `Ready: ${data.user}`);
        smtpStatusBadge.querySelector('.status-text').textContent = `Ready: ${label}`;
        smtpStatusBadge.title = `Verified Accounts: ${data.user}`;
      } else {
        smtpStatusBadge.className = 'status-indicator offline';
        smtpStatusBadge.querySelector('.status-text').textContent =
          data.totalCount === 0 ? 'Gmail disconnected' : 'Gmail connection failed';
        smtpStatusBadge.title = data.error || (data.totalCount === 0
          ? 'No Gmail sender is configured.'
          : 'Could not verify the Gmail senders.');
      }
    } catch (err) {
      smtpStatusBadge.className = 'status-indicator offline';
      smtpStatusBadge.querySelector('.status-text').textContent = 'Backend Offline';
      showToast('Could not reach backend server.', 'error');
    }
  }

  recheckSmtpBtn.addEventListener('click', verifySmtpConnection);

  // -------------------------------------------------------------
  // 2. Resume Dropzone & File Handling
  // -------------------------------------------------------------
  browseResumeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    resumeFileInput.click();
  });

  resumeDropzone.addEventListener('click', () => {
    if (!resumeFile) resumeFileInput.click();
  });

  resumeDropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    resumeDropzone.classList.add('dragover');
  });

  resumeDropzone.addEventListener('dragleave', () => {
    resumeDropzone.classList.remove('dragover');
  });

  resumeDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    resumeDropzone.classList.remove('dragover');
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleResumeSelection(e.dataTransfer.files[0]);
    }
  });

  resumeFileInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files.length > 0) {
      handleResumeSelection(e.target.files[0]);
    }
  });

  removeFileBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    resumeFile = null;
    hasPreloadedResume = false;
    resumeFileInput.value = '';
    dropzoneFilled.classList.add('hidden');
    dropzoneEmpty.classList.remove('hidden');
    if (resumeParsedBadge) resumeParsedBadge.classList.add('hidden');
    cachedResumeDraft = null;
    document.getElementById('autoResumeNameDisplay').textContent = 'No resume attached';
    document.getElementById('autoResumeSizeDisplay').textContent = '';
    document.getElementById('autoResumeStatusBadge').textContent = '';
    document.getElementById('autoChangeResumeBtn').textContent = 'Upload';
    showToast('Resume attachment removed.', 'info');
  });

  async function extractResumeProfile(file = null) {
    try {
      const formData = new FormData();
      if (file) {
        formData.append('resume', file);
      }

      const res = await fetch(`${API_BASE}/api/extract-resume`, {
        method: 'POST',
        body: file ? formData : undefined
      });
      const data = await res.json();
      if (!res.ok || !data.success || !data.candidate) {
        if (file) showToast(data.error || 'Could not read the resume PDF.', 'error');
        return false;
      }
      cachedResumeDraft = data.suggested;

      // Auto-fill fields if not already typed or if new file
      if (data.suggested.senderName) {
        senderNameInput.value = data.suggested.senderName;
      }
      if (data.suggested.subject) {
        emailSubjectInput.value = data.suggested.subject;
      }
      if (data.suggested.message) {
        emailMessageInput.value = data.suggested.message;
      }
      updateLivePreview();

      // Show parsed badge card
      if (resumeParsedBadge) {
        if (parsedCandidateName) parsedCandidateName.textContent = data.candidate.name || 'Candidate';
        const contactParts = [];
        if (data.candidate.email) contactParts.push(data.candidate.email);
        if (data.candidate.phone) contactParts.push(data.candidate.phone);
        if (parsedCandidateContact) parsedCandidateContact.textContent = contactParts.join(' • ');

        if (parsedCandidateSkills) {
          parsedCandidateSkills.innerHTML = '';
          (data.candidate.skills || []).forEach(skill => {
            const pill = document.createElement('span');
            pill.className = 'skill-pill';
            pill.textContent = skill;
            parsedCandidateSkills.appendChild(pill);
          });
        }
        resumeParsedBadge.classList.remove('hidden');
      }

      return true;
    } catch (err) {
      if (file) showToast('Could not upload the resume PDF.', 'error');
      return false;
    }
  }

  if (reapplyDraftBtn) {
    reapplyDraftBtn.addEventListener('click', () => {
      if (cachedResumeDraft) {
        senderNameInput.value = cachedResumeDraft.senderName || senderNameInput.value;
        emailSubjectInput.value = cachedResumeDraft.subject || emailSubjectInput.value;
        emailMessageInput.value = cachedResumeDraft.message || emailMessageInput.value;
        showToast('Auto-generated pitch re-applied to form!', 'info');
      }
    });
  }

  // Resume Quick Action Buttons
  if (uploadDifferentResumeBtn) {
    uploadDifferentResumeBtn.addEventListener('click', () => resumeFileInput.click());
  }
  if (changeResumeBtn) {
    changeResumeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      resumeFileInput.click();
    });
  }

  // Live Email Personalization Preview Controller
  function updateLivePreview() {
    let sampleName = 'Jordan Lee';
    let sampleCompany = 'Example Company';
    let sampleEmail = 'recruiter@example.test';

    if (Array.isArray(allContacts) && allContacts.length > 0) {
      const firstValid = allContacts.find(c => c && c.email && c.name && c.company && c.name.toLowerCase() !== 'hiring manager') || allContacts[0];
      if (firstValid) {
        sampleName = firstValid.name || sampleName;
        sampleCompany = firstValid.company || sampleCompany;
        sampleEmail = firstValid.email || sampleEmail;
      }
    }

    if (previewSampleTag) {
      previewSampleTag.textContent = `Sample: ${sampleName} (${sampleCompany})`;
    }
    if (previewRecipient) {
      previewRecipient.textContent = `${sampleName} <${sampleEmail}>`;
    }
    if (previewSubject && emailSubjectInput) {
      let sub = emailSubjectInput.value
        .replace(/{{\s*name\s*}}/gi, sampleName)
        .replace(/{{\s*company\s*}}/gi, sampleCompany);
      previewSubject.textContent = sub;
    }
    if (previewBody && emailMessageInput) {
      let msg = emailMessageInput.value
        .replace(/{{\s*name\s*}}/gi, sampleName)
        .replace(/{{\s*company\s*}}/gi, sampleCompany)
        .replace(/{{\s*(sender_email|email|my_email)\s*}}/gi, 'sender@yourdomain.com [Auto-swaps to sending account]')
        .replace(/^Dear\s+Hiring\s+Manager,/i, `Dear ${sampleName},`)
        .replace(/at\s+your\s+company/gi, `at ${sampleCompany}`);
      previewBody.textContent = msg;
    }
  }

  if (emailSubjectInput) emailSubjectInput.addEventListener('input', updateLivePreview);
  if (emailMessageInput) emailMessageInput.addEventListener('input', updateLivePreview);
  if (senderNameInput) senderNameInput.addEventListener('input', updateLivePreview);

  let resumeUploadPending = false;

  async function handleResumeSelection(file) {
    if (!file) return;
    if (resumeUploadPending) return;

    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      showToast('Only PDF files (.pdf) are supported.', 'error');
      return;
    }

    if (file.size > 10 * 1024 * 1024) {
      showToast('File size exceeds the 10MB limit.', 'error');
      return;
    }

    resumeUploadPending = true;
    try {
      if (!await extractResumeProfile(file)) return;
    } finally {
      resumeUploadPending = false;
    }

    resumeFile = file;
    hasPreloadedResume = true;
    fileNameDisplay.textContent = file.name;
    fileSizeDisplay.textContent = formatBytes(file.size);

    const autoResumeName = document.getElementById('autoResumeNameDisplay');
    document.getElementById('autoResumeStatusBadge').textContent = 'Ready';
    document.getElementById('autoChangeResumeBtn').textContent = 'Replace';
    const autoResumeSize = document.getElementById('autoResumeSizeDisplay');
    if (autoResumeName) autoResumeName.textContent = file.name;
    if (autoResumeSize) autoResumeSize.textContent = `Attached from local upload (${formatBytes(file.size)})`;

    dropzoneEmpty.classList.add('hidden');
    dropzoneFilled.classList.remove('hidden');
    showToast(`Attached: ${file.name}`, 'success');

  }

  async function checkDefaultResume() {
    try {
      const res = await fetch(`${API_BASE}/api/default-resume`);
      const data = await res.json();
      if (data.exists) {
        fileNameDisplay.textContent = data.filename;
        fileSizeDisplay.textContent = formatBytes(data.size);
        dropzoneEmpty.classList.add('hidden');
        dropzoneFilled.classList.remove('hidden');
        hasPreloadedResume = true;

        const autoResumeName = document.getElementById('autoResumeNameDisplay');
        const autoResumeSize = document.getElementById('autoResumeSizeDisplay');
        if (autoResumeName) autoResumeName.textContent = data.filename;
        if (autoResumeSize) autoResumeSize.textContent = `Default resume · ${formatBytes(data.size)}`;

        document.getElementById('autoResumeStatusBadge').textContent = 'Ready';
        // Auto-extract candidate profile from preloaded resume
        extractResumeProfile();
      } else {
        document.getElementById('autoResumeNameDisplay').textContent = 'No resume attached';
        document.getElementById('autoChangeResumeBtn').textContent = 'Upload';
      }
    } catch (e) {}
  }

  function formatBytes(bytes) {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }

  // -------------------------------------------------------------
  // 3. Tag Helper Buttons
  // -------------------------------------------------------------
  document.querySelectorAll('.pill-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-insert') === 'subject' ? 'emailSubject' : 'emailMessage';
      const val = btn.getAttribute('data-val');
      const inputEl = document.getElementById(targetId);

      const start = inputEl.selectionStart || inputEl.value.length;
      const end = inputEl.selectionEnd || inputEl.value.length;
      const text = inputEl.value;

      inputEl.value = text.substring(0, start) + val + text.substring(end);
      inputEl.focus();
      inputEl.selectionStart = inputEl.selectionEnd = start + val.length;
    });
  });

  // -------------------------------------------------------------
  // 4. Tabs Navigation
  // -------------------------------------------------------------
  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      tabBtns.forEach(b => b.classList.remove('active'));
      tabContents.forEach(c => c.classList.remove('active'));

      btn.classList.add('active');
      activeTab = btn.getAttribute('data-tab');
      document.getElementById(activeTab).classList.add('active');
      updateSendButtonCount();
      if (activeTab === 'vaultTab') {
        loadVaultData();
      }
    });
  });

  // -------------------------------------------------------------
  // 5. Contacts & Sent History Loading
  // -------------------------------------------------------------
  function contactDeliveryState(entry) {
    if (!entry) return 'pending';
    if (entry.status === 'bounced' || entry.bounced) return 'bounced';
    if (entry.status === 'sent') return 'sent';
    if (/^(?:failed|skipped)/.test(entry.status || '')) return 'failed';
    return 'pending';
  }

  async function loadHistory() {
    const request = ++historyRequest;
    try {
      const res = await fetch(`${API_BASE}/api/history`);
      const data = await res.json();
      if (!res.ok || request !== historyRequest) return;
      historyMap = new Map();
      for (const item of data.history || []) {
        const email = (item.email || '').toLowerCase().trim();
        const state = contactDeliveryState(item);
        if (!email || state === 'pending') continue;
        if (!['sent', 'bounced'].includes(state) && contactDeliveryState(historyMap.get(email)) === 'bounced') continue;
        historyMap.set(email, item);
      }
      sentEmailsSet = new Set(historyMap.keys());
      updateFilterCounts();
    } catch {}
  }

  function updateFilterCounts() {
    let sentCount = 0;
    let skippedCount = 0;
    let pendingCount = 0;

    allContacts.forEach(c => {
      const cleanEmail = (c.email || '').toLowerCase().trim();
      const hist = historyMap.get(cleanEmail);
      const state = contactDeliveryState(hist);
      if (state === 'sent') {
        sentCount++;
      } else if (state === 'failed' || state === 'bounced') {
        skippedCount++;
      } else {
        pendingCount++;
      }
    });

    const chipAll = document.getElementById('chipAllCount');
    const chipSent = document.getElementById('chipSentCount');
    const chipSkipped = document.getElementById('chipSkippedCount');
    const chipPending = document.getElementById('chipPendingCount');

    if (chipAll) chipAll.textContent = allContacts.length;
    if (chipSent) chipSent.textContent = sentCount;
    if (chipSkipped) chipSkipped.textContent = skippedCount;
    if (chipPending) chipPending.textContent = pendingCount;
    if (savedCountBadge) savedCountBadge.textContent = pendingCount;

    // Keep Left Panel metrics 100% in sync with overall database totals
    if (metricSent) metricSent.textContent = sentCount;
    if (metricRemaining) metricRemaining.textContent = pendingCount;
    if (metricSkipped) metricSkipped.textContent = skippedCount;
    if (metricFailed) metricFailed.textContent = 0;
    if (statSent) statSent.textContent = sentCount;
    if (statFailed) statFailed.textContent = 0;
    if (statTotal) statTotal.textContent = allContacts.length;

    updateSendButtonCount();
  }

  async function loadSavedContacts() {
    try {
      await loadHistory();
      const res = await fetch(`${API_BASE}/api/contacts`);
      const data = await res.json();
      allContacts = data.contacts || [];
      updateFilterCounts();
      applyFilter();
      updateLivePreview();
    } catch (err) {
      contactsTableBody.innerHTML = `<tr><td colspan="6" class="empty-state">Error loading contacts: ${err.message}</td></tr>`;
    }
  }

  async function loadValidationStats() {
    try {
      const res = await fetch(`${API_BASE}/api/validation/stats`);
      const data = await res.json();
      if (data && data.success && data.stats) {
        const s = data.stats;
        if (vstatValid) vstatValid.textContent = s.valid || 0;
        if (vstatInvalid) vstatInvalid.textContent = s.invalid || 0;
        if (vstatSuppressed) vstatSuppressed.textContent = s.suppressed || 0;
        if (vstatPending) vstatPending.textContent = s.pendingVerification || 0;
        if (vstatTempFail) vstatTempFail.textContent = s.temporaryFailures || 0;
      }
    } catch (err) {
      console.warn('Failed to load validation stats:', err.message);
    }
  }

  if (refreshValidationStatsBtn) {
    refreshValidationStatsBtn.addEventListener('click', async () => {
      await loadValidationStats();
      showToast('RFC 5321 deliverability stats updated!', 'info');
    });
  }

  function applyFilter() {
    const query = (contactSearchInput.value || '').trim().toLowerCase();

    filteredContacts = allContacts.filter(c => {
      const cleanEmail = (c.email || '').toLowerCase().trim();
      const hist = historyMap.get(cleanEmail);

      // Status filter check
      const state = contactDeliveryState(hist);
      if (currentStatusFilter === 'sent' && state !== 'sent') return false;
      if (currentStatusFilter === 'skipped' && state !== 'failed' && state !== 'bounced') return false;
      if (currentStatusFilter === 'pending' && state !== 'pending') return false;

      // Search query check
      if (query) {
        const matchName = c.name && c.name.toLowerCase().includes(query);
        const matchEmail = c.email && c.email.toLowerCase().includes(query);
        const matchCompany = c.company && c.company.toLowerCase().includes(query);
        const matchTitle = c.title && c.title.toLowerCase().includes(query);
        if (!matchName && !matchEmail && !matchCompany && !matchTitle) return false;
      }

      return true;
    });

    renderContactsTable();
  }

  contactSearchInput.addEventListener('input', applyFilter);

  // Status Filter Chips Click Handlers
  document.querySelectorAll('.filter-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-chip').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentStatusFilter = btn.getAttribute('data-status-filter') || 'all';
      applyFilter();
    });
  });

  function renderContactsTable() {
    if (filteredContacts.length === 0) {
      contactsTableBody.innerHTML = `<tr><td colspan="6" class="empty-state">No contacts found in this filter view.</td></tr>`;
      masterCheckbox.checked = false;
      return;
    }

    const rowsHtml = filteredContacts.map(c => {
      const cleanEmail = (c.email || '').toLowerCase().trim();
      const isSelected = selectedContactEmails.has(cleanEmail);
      const hist = historyMap.get(cleanEmail);

      const state = contactDeliveryState(hist);
      let statusBadgeHtml = '<span class="table-status-badge pending">In queue</span>';
      let subReason = '';
      if (state === 'sent') {
        statusBadgeHtml = '<span class="table-status-badge sent">SMTP accepted</span>';
        if (hist.timestamp) subReason = new Date(hist.timestamp).toLocaleString();
      } else if (state === 'bounced') {
        statusBadgeHtml = '<span class="table-status-badge failed">Bounced</span>';
        subReason = hist.recipientInvalid ? 'Address not found' : 'Delivery failed';
      } else if (state === 'failed') {
        statusBadgeHtml = '<span class="table-status-badge failed">Failed / skipped</span>';
        subReason = (hist.error || 'Delivery did not start').slice(0, 96);
      }

      return `
        <tr class="${isSelected ? 'selected' : ''}" data-email="${cleanEmail}">
          <td>
            <input type="checkbox" class="contact-checkbox" data-email="${cleanEmail}" ${isSelected ? 'checked' : ''}>
          </td>
          <td class="col-status">
            ${statusBadgeHtml}
            ${subReason ? `<div class="status-reason" title="${escapeHtml(hist && hist.error ? hist.error : subReason)}">${escapeHtml(subReason)}</div>` : ''}
          </td>
          <td class="col-name">
            <strong>${escapeHtml(c.name || 'Hiring Manager')}</strong>
          </td>
          <td class="col-email"><code>${escapeHtml(c.email)}</code></td>
          <td class="col-company">${escapeHtml(c.company || '—')}</td>
          <td class="col-title">${escapeHtml(c.title || '—')}</td>
        </tr>
      `;
    }).join('');

    contactsTableBody.innerHTML = rowsHtml;

    contactsTableBody.querySelectorAll('.contact-checkbox').forEach(cb => {
      cb.addEventListener('change', () => {
        const email = cb.getAttribute('data-email');
        if (cb.checked) {
          selectedContactEmails.add(email);
        } else {
          selectedContactEmails.delete(email);
        }
        cb.closest('tr').classList.toggle('selected', cb.checked);
        syncMasterCheckboxState();
        updateSendButtonCount();
      });
    });

    syncMasterCheckboxState();
    updateSendButtonCount();
  }

  function syncMasterCheckboxState() {
    if (filteredContacts.length === 0) {
      masterCheckbox.checked = false;
      masterCheckbox.indeterminate = false;
      return;
    }

    const selectedVisible = filteredContacts.filter(c => selectedContactEmails.has(c.email.toLowerCase())).length;
    if (selectedVisible === 0) {
      masterCheckbox.checked = false;
      masterCheckbox.indeterminate = false;
    } else if (selectedVisible === filteredContacts.length) {
      masterCheckbox.checked = true;
      masterCheckbox.indeterminate = false;
    } else {
      masterCheckbox.checked = false;
      masterCheckbox.indeterminate = true;
    }
  }

  masterCheckbox.addEventListener('change', () => {
    const check = masterCheckbox.checked;
    filteredContacts.forEach(c => {
      const email = c.email.toLowerCase();
      if (check) {
        selectedContactEmails.add(email);
      } else {
        selectedContactEmails.delete(email);
      }
    });
    renderContactsTable();
  });

  // Batch Selectors
  selectFirst10Btn.addEventListener('click', () => {
    selectedContactEmails.clear();
    const batch = filteredContacts.filter(c => !sentEmailsSet.has(c.email.toLowerCase())).slice(0, 10);
    batch.forEach(c => selectedContactEmails.add(c.email.toLowerCase()));
    renderContactsTable();
    showToast(`Selected ${batch.length} unsent contacts (Warm-up batch).`, 'info');
  });

  selectFirst50Btn.addEventListener('click', () => {
    selectedContactEmails.clear();
    const batch = filteredContacts.filter(c => !sentEmailsSet.has(c.email.toLowerCase())).slice(0, 50);
    batch.forEach(c => selectedContactEmails.add(c.email.toLowerCase()));
    renderContactsTable();
    showToast(`Selected ${batch.length} unsent contacts (Safe daily batch).`, 'info');
  });

  selectFirst100Btn.addEventListener('click', () => {
    selectedContactEmails.clear();
    const batch = filteredContacts.filter(c => !sentEmailsSet.has(c.email.toLowerCase())).slice(0, 100);
    batch.forEach(c => selectedContactEmails.add(c.email.toLowerCase()));
    renderContactsTable();
    showToast(`Selected ${batch.length} unsent contacts.`, 'info');
  });

  selectAllFilteredBtn.addEventListener('click', () => {
    filteredContacts.forEach(c => selectedContactEmails.add(c.email.toLowerCase()));
    renderContactsTable();
    showToast(`Selected all ${filteredContacts.length} contacts.`, 'info');
  });

  clearSelectionBtn.addEventListener('click', () => {
    selectedContactEmails.clear();
    renderContactsTable();
    showToast('Selection cleared.', 'info');
  });

  transferToManualBtn.addEventListener('click', () => {
    const selected = getSelectedContacts();
    if (selected.length === 0) {
      showToast('Select at least one contact to copy.', 'error');
      return;
    }
    const emailList = selected.map(c => c.email).join('\n');
    manualEmails.value = emailList;
    updateManualDetectedCount();
    tabBtns[1].click();
    showToast(`Copied ${selected.length} emails to manual editor.`, 'success');
  });

  function getSelectedContacts() {
    return allContacts.filter(c => selectedContactEmails.has(c.email.toLowerCase()));
  }

  // -------------------------------------------------------------
  // 6. Manual Textarea Handling
  // -------------------------------------------------------------
  function parseManualEmails(deduplicate = true) {
    const raw = manualEmails.value;
    const matches = raw.match(EMAIL_REGEX) || [];
    const emails = matches.map(email => email.toLowerCase());
    return deduplicate ? [...new Set(emails)] : emails;
  }

  function updateManualDetectedCount() {
    const emails = parseManualEmails();
    manualDetectedCount.textContent = emails.length;
    if (activeTab === 'manualTab') {
      updateSendButtonCount();
    }
  }

  manualEmails.addEventListener('input', updateManualDetectedCount);

  cleanManualBtn.addEventListener('click', () => {
    const unique = parseManualEmails();
    manualEmails.value = unique.join('\n');
    updateManualDetectedCount();
    showToast(`Deduplicated: ${unique.length} valid email(s).`, 'info');
  });

  saveManualToDbBtn.addEventListener('click', async () => {
    const emails = parseManualEmails();
    if (emails.length === 0) {
      showToast('No valid emails to save.', 'error');
      return;
    }

    const newContacts = emails.map(email => ({
      email,
      name: email.split('@')[0].replace(/[._]/g, ' '),
      company: '',
      title: 'Hiring Contact'
    }));

    try {
      const res = await fetch(`${API_BASE}/api/contacts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contacts: newContacts, overwrite: false })
      });
      const data = await res.json();
      showToast(data.message || 'Saved contacts.', 'success');
      loadSavedContacts();
    } catch (err) {
      showToast('Failed to save contacts: ' + err.message, 'error');
    }
  });

  // -------------------------------------------------------------
  // 7. HR Contact PDF Importer
  // -------------------------------------------------------------
  browseHrPdfBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    hrPdfInput.click();
  });

  hrPdfDropzone.addEventListener('click', () => {
    hrPdfInput.click();
  });

  hrPdfDropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    hrPdfDropzone.classList.add('dragover');
  });

  hrPdfDropzone.addEventListener('dragleave', () => {
    hrPdfDropzone.classList.remove('dragover');
  });

  hrPdfDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    hrPdfDropzone.classList.remove('dragover');
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleHrPdfImport(e.dataTransfer.files[0]);
    }
  });

  hrPdfInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files.length > 0) {
      handleHrPdfImport(e.target.files[0]);
    }
  });

  // Prominent Step 2 HR PDF Quick Banner Listeners
  if (quickUploadHrPdfBtn) {
    quickUploadHrPdfBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      quickHrPdfInput.click();
    });
  }

  if (hrPdfQuickBanner) {
    hrPdfQuickBanner.addEventListener('click', (e) => {
      if (e.target !== quickUploadHrPdfBtn) {
        quickHrPdfInput.click();
      }
    });

    hrPdfQuickBanner.addEventListener('dragover', (e) => {
      e.preventDefault();
      hrPdfQuickBanner.classList.add('dragover');
    });

    hrPdfQuickBanner.addEventListener('dragleave', () => {
      hrPdfQuickBanner.classList.remove('dragover');
    });

    hrPdfQuickBanner.addEventListener('drop', (e) => {
      e.preventDefault();
      hrPdfQuickBanner.classList.remove('dragover');
      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        handleHrPdfImport(e.dataTransfer.files[0], quickImportStatusArea, quickImportStatusText);
      }
    });
  }

  if (quickHrPdfInput) {
    quickHrPdfInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        handleHrPdfImport(e.target.files[0], quickImportStatusArea, quickImportStatusText);
      }
    });
  }

  async function handleHrPdfImport(file, statusAreaEl = null, statusTextEl = null) {
    if (!file) return;

    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      showToast('Please upload a valid PDF document.', 'error');
      return;
    }

    const activeStatusArea = statusAreaEl || importStatusArea;
    const activeStatusText = statusTextEl || importStatusText;

    if (hrPdfNameDisplay) hrPdfNameDisplay.textContent = file.name;
    if (hrPdfDropEmpty) hrPdfDropEmpty.classList.add('hidden');
    if (hrPdfDropFilled) hrPdfDropFilled.classList.remove('hidden');
    if (activeStatusArea) activeStatusArea.classList.remove('hidden');
    if (activeStatusText) activeStatusText.textContent = `Parsing ${file.name}... Extracting HR contacts...`;

    const formData = new FormData();
    formData.append('pdf', file);

    try {
      const res = await fetch(`${API_BASE}/api/extract-contacts`, {
        method: 'POST',
        body: formData
      });
      const data = await res.json();

      if (data.success && data.contacts && data.contacts.length > 0) {
        if (activeStatusText) activeStatusText.textContent = `Extracted ${data.count} contacts! Database updated...`;
        showToast(`Extracted ${data.count} HR contacts! Assigned to ${data.docLabel}.`, 'success');
        await loadSavedContacts();
        await loadVaultData();
        if (tabBtns && tabBtns[0]) tabBtns[0].click();
      } else {
        showToast(data.error || 'No email contacts could be extracted from this PDF.', 'error');
      }
    } catch (err) {
      showToast('Failed to parse PDF: ' + err.message, 'error');
    } finally {
      if (activeStatusArea) activeStatusArea.classList.add('hidden');
    }
  }

  // -------------------------------------------------------------
  // 8. Count Helper & Send Button Label
  // -------------------------------------------------------------
  function updateSendButtonCount() {
    let count = 0;
    if (activeTab !== 'manualTab') {
      if (selectedContactEmails.size > 0) {
        count = selectedContactEmails.size;
      } else {
        const pending = allContacts.filter(c => {
          const cleanEmail = (c.email || '').toLowerCase().trim();
          const hist = historyMap.get(cleanEmail);
          return contactDeliveryState(hist) === 'pending';
        });
        count = pending.length;
      }
    } else {
      count = parseManualEmails().length;
    }

    selectedContactCount.textContent = selectedContactEmails.size;
    const batchSize = batchSizeInput.value || 50;
    const pauseMins = pauseMinutesInput.value || 30;
    campaignBtnLabel.textContent = `Review campaign · ${count} contacts · ${batchSize} per batch${Number(pauseMins) ? ` · ${pauseMins} min cooldown` : ''}`;
  }

  batchSizeInput.addEventListener('input', async () => {
    updateSendButtonCount();
    try {
      const val = parseInt(batchSizeInput.value, 10);
      if (val > 0) {
        await fetch(`${API_BASE}/api/campaign/update-config`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ batchSize: val })
        });
      }
    } catch (e) {}
  });

  pauseMinutesInput.addEventListener('change', async () => {
    updateSendButtonCount();
    try {
      const val = parseInt(pauseMinutesInput.value, 10);
      if (val > 0) {
        await fetch(`${API_BASE}/api/campaign/update-config`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pauseMinutes: val })
        });
      }
    } catch (e) {}
  });

  // -------------------------------------------------------------
  // 9. AUTOPILOT CAMPAIGN ENGINE CONTROLS
  // -------------------------------------------------------------
  startCampaignBtn.addEventListener('click', async () => {
    if (!resumeFile && !hasPreloadedResume) {
      showToast('Please upload your Resume PDF first.', 'error');
      resumeDropzone.scrollIntoView({ behavior: 'smooth' });
      return;
    }

    const senderName = senderNameInput.value.trim();
    const subject = emailSubjectInput.value.trim();
    const message = emailMessageInput.value.trim();
    const batchSize = parseInt(batchSizeInput.value, 10) || 50;
    const pauseMinutes = Number(pauseMinutesInput.value);

    if (!subject) {
      showToast('Please enter an email subject line.', 'error');
      emailSubjectInput.focus();
      return;
    }

    if (!message) {
      showToast('Please enter your cover email message.', 'error');
      emailMessageInput.focus();
      return;
    }

    // Determine recipients
    let recipientsList = [];
    if (activeTab !== 'manualTab') {
      recipientsList = selectedContactEmails.size > 0 ? getSelectedContacts() : allContacts;
    } else {
      const rawEmails = parseManualEmails(false);
      recipientsList = rawEmails.map(email => ({ email }));
    }

    if (recipientsList.length === 0) {
      showToast('No recipients available to send to.', 'error');
      return;
    }

    const formData = new FormData();
    if (resumeFile) {
      formData.append('resume', resumeFile);
    }
    formData.append('senderName', senderName);
    formData.append('subject', subject);
    formData.append('message', message);
    formData.append('batchSize', batchSize.toString());
    formData.append('pauseMinutes', pauseMinutes.toString());
    formData.append('recipients', JSON.stringify(recipientsList));
    const isDryRun = manualDryRunCheckbox ? manualDryRunCheckbox.checked : false;
    formData.append('dryRun', isDryRun);
    const approved = await showCampaignReview({
      recipients: recipientsList, subject, message, resumeName: resumeFile?.name, batchSize, pauseMinutes, dryRun: isDryRun
    });
    if (!approved) return;
    hasPromptedCleanup = false;

    try {
      startCampaignBtn.disabled = true;
      campaignBtnLabel.textContent = 'Starting campaign…';

      const res = await fetch(`${API_BASE}/api/campaign/start`, {
        method: 'POST',
        body: formData
      });
      const data = await res.json();

      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to start campaign.');
      }

      showToast(`Autopilot launched! Running Batch 1...`, 'success');
      startCampaignPolling();
    } catch (err) {
      showToast(err.message, 'error');
      startCampaignBtn.disabled = false;
      updateSendButtonCount();
    }
  });

  const campaignReviewDialog = document.getElementById('campaignReviewDialog');
  const reviewSummary = document.getElementById('campaignReviewSummary');
  const reviewMetrics = document.getElementById('campaignReviewMetrics');
  const reviewSample = document.getElementById('campaignReviewSample');
  const reviewRecipient = document.getElementById('campaignReviewRecipient');
  const reviewNote = document.getElementById('campaignReviewNote');
  const reviewStart = document.getElementById('campaignReviewStart');

  function setReviewMetrics(metrics) {
    reviewMetrics.replaceChildren(...metrics.map(([name, value]) => {
      const item = document.createElement('div');
      const number = document.createElement('strong');
      const label = document.createElement('span');
      number.textContent = String(value);
      label.textContent = name;
      item.append(number, label);
      return item;
    }));
  }

  function showCampaignReview(settings) {
    if (campaignReviewDialog.open) return Promise.resolve(false);
    const { recipients, dryRun, audience, batchSize, pauseMinutes } = settings;
    const controller = new AbortController();
    let requestVersion = 0;
    campaignReviewDialog.returnValue = '';
    reviewStart.disabled = true;
    reviewStart.textContent = dryRun ? 'Start dry run' : 'Start campaign';
    reviewSample.classList.add('hidden');
    reviewRecipient.replaceChildren();
    setReviewMetrics([
      ['Batch size', batchSize],
      ['Cooldown', Number(pauseMinutes) ? `${pauseMinutes} min` : 'None'],
      ['Mode', dryRun ? 'Dry run' : 'Live sending']
    ]);
    reviewNote.textContent = recipients
      ? 'The queue can change before dispatch. DNS, sender selection, and company deduplication run again as each message is processed.'
      : 'Autopilot discovers and validates recipients after launch. Message templates and resume variants are selected for each recipient.';
    reviewSummary.textContent = recipients ? 'Checking the selected recipients…' : `Audience: ${audience || 'All targets'}.`;
    reviewStart.disabled = Boolean(recipients);

    async function loadSample(sampleEmail) {
      const version = ++requestVersion;
      reviewStart.disabled = true;
      reviewRecipient.disabled = true;
      try {
        const response = await fetch(`${API_BASE}/api/campaign/review`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...settings, sampleEmail }), signal: controller.signal
        });
        const data = await response.json();
        if (controller.signal.aborted || version !== requestVersion) return;
        if (!response.ok) throw new Error(data.error || 'Campaign review failed.');
        reviewSummary.textContent = `${data.eligible.length} of ${data.total} recipients passed the local checks.`;
        setReviewMetrics([
          ['Eligible', data.eligible.length], ['Duplicates', data.skipped.duplicate],
          ['Already contacted', data.skipped.contacted], ['Suppressed', data.skipped.suppressed],
          ['Invalid', data.skipped.invalid], ['Batch size', batchSize],
          ['Cooldown', Number(pauseMinutes) ? `${pauseMinutes} min` : 'None'],
          ['Mode', dryRun ? 'Dry run' : 'Live sending']
        ]);
        reviewRecipient.replaceChildren(...data.eligible.map(email => new Option(email, email)));
        reviewSample.classList.toggle('hidden', !data.sample);
        if (data.sample) {
          reviewRecipient.value = data.sample.email;
          document.getElementById('campaignReviewAttachment').textContent = data.sample.attachment || 'No PDF available';
          document.getElementById('campaignReviewSubject').textContent = data.sample.subject;
          document.getElementById('campaignReviewMessage').textContent = data.sample.message;
          reviewStart.disabled = !data.sample.attachment;
        } else {
          reviewNote.textContent = 'Choose eligible recipients before starting.';
        }
      } catch (error) {
        if (!controller.signal.aborted && version === requestVersion) {
          reviewSummary.textContent = error.message || 'Could not load the campaign review.';
          reviewSample.classList.add('hidden');
        }
      } finally {
        if (!controller.signal.aborted && version === requestVersion) reviewRecipient.disabled = false;
      }
    }

    const onChange = () => loadSample(reviewRecipient.value);
    reviewRecipient.addEventListener('change', onChange);
    campaignReviewDialog.showModal();
    if (recipients) loadSample();
    return new Promise(resolve => {
      campaignReviewDialog.addEventListener('close', () => {
        controller.abort();
        reviewRecipient.removeEventListener('change', onChange);
        resolve(campaignReviewDialog.returnValue === 'start' && !reviewStart.disabled);
      }, { once: true });
    });
  }

  // Pause Campaign
  pauseCampaignBtn.addEventListener('click', async () => {
    try {
      const res = await fetch(`${API_BASE}/api/campaign/pause`, { method: 'POST' });
      const data = await res.json();
      showToast('Campaign paused.', 'info');
      syncCampaignStatus(data.status);
    } catch (e) {
      showToast(e.message, 'error');
    }
  });

  // Resume Campaign
  resumeCampaignBtn.addEventListener('click', async () => {
    try {
      const res = await fetch(`${API_BASE}/api/campaign/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ immediate: true })
      });
      const data = await res.json();
      showToast('Resuming next batch immediately!', 'success');
      syncCampaignStatus(data.status);
    } catch (e) {
      showToast(e.message, 'error');
    }
  });

  // Stop Campaign
  stopCampaignBtn.addEventListener('click', async () => {
    if (!confirm('Are you sure you want to completely stop the campaign queue?')) return;
    try {
      const res = await fetch(`${API_BASE}/api/campaign/stop`, { method: 'POST' });
      const data = await res.json();
      showToast('Campaign stopped and queue cleared.', 'info');
      syncCampaignStatus(data.status);
    } catch (e) {
      showToast(e.message, 'error');
    }
  });

  // Polling campaign status every second
  function startCampaignPolling() {
    if (campaignPollInterval) clearInterval(campaignPollInterval);
    pollCampaignStatus();
    campaignPollInterval = setInterval(pollCampaignStatus, 1000);
  }

  async function pollCampaignStatus() {
    try {
      const res = await fetch(`${API_BASE}/api/campaign/status`);
      const status = await res.json();
      syncCampaignStatus(status);
    } catch (e) {}
  }

  function syncCampaignStatus(status) {
    if (!status) return;

    const isActive = ['running_batch', 'waiting_pause', 'paused'].includes(status.status);

    if (isActive) {
      autopilotDeck.classList.remove('hidden');
      startCampaignBtn.disabled = true;
    } else {
      startCampaignBtn.disabled = false;
      updateSendButtonCount();
      if (status.status === 'completed' || status.status === 'stopped') {
        setTimeout(() => {
          autopilotDeck.classList.add('hidden');
        }, 5000);
      }
    }

    // Update status badge
    autopilotStatusBadge.className = `autopilot-badge ${status.status}`;
    if (status.status === 'running_batch') {
      const current = status.sentInCurrentBatch || 0;
      const target = status.batchSize || 50;
      autopilotStatusText.textContent = `Batch ${status.currentBatch}/${status.totalBatches}: Sent ${current}/${target} (Resting 30m after ${target})...`;
      pauseCampaignBtn.classList.remove('hidden');
      resumeCampaignBtn.classList.add('hidden');
      countdownContainer.classList.add('hidden');
    } else if (status.status === 'waiting_pause') {
      const bSize = status.batchSize || 50;
      autopilotStatusText.textContent = `Batch ${status.currentBatch} Done (${bSize} sent)! Resting 30 mins...`;
      pauseCampaignBtn.classList.remove('hidden');
      resumeCampaignBtn.classList.remove('hidden');
      countdownContainer.classList.remove('hidden');
      if (countdownSubText) {
        countdownSubText.textContent = `Domain pre-check will scan next ${bSize} recipients`;
      }

      // Countdown display
      const mins = Math.max(0, Math.floor(status.secondsUntilNext / 60));
      const secs = Math.max(0, status.secondsUntilNext % 60);
      if (status.secondsUntilNext <= 0) {
        countdownTimer.textContent = 'Preparing...';
        if (countdownSubText) countdownSubText.textContent = '🚀 Preparing next batch candidates & verifying DNS MX...';
      } else {
        countdownTimer.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
      }
    } else if (status.status === 'paused') {
      autopilotStatusText.textContent = `Campaign Paused`;
      pauseCampaignBtn.classList.add('hidden');
      resumeCampaignBtn.classList.remove('hidden');
      countdownContainer.classList.add('hidden');
    } else if (status.status === 'completed') {
      autopilotStatusText.textContent = `Campaign Completed!`;
      pauseCampaignBtn.classList.add('hidden');
      resumeCampaignBtn.classList.add('hidden');
      countdownContainer.classList.add('hidden');
      if (!hasPromptedCleanup) {
        hasPromptedCleanup = true;
        showCleanupModal();
      }
    }

    // Update Metrics
    if (status.stats) {
      const chipSent = document.getElementById('chipSentCount');
      const chipPending = document.getElementById('chipPendingCount');
      const chipSkipped = document.getElementById('chipSkippedCount');

      const displaySent = (allContacts && allContacts.length > 0 && chipSent) ? chipSent.textContent : status.stats.sent;
      const displayRemaining = (allContacts && allContacts.length > 0 && chipPending) ? chipPending.textContent : status.remainingInQueue;
      const displaySkipped = (allContacts && allContacts.length > 0 && chipSkipped) ? chipSkipped.textContent : status.stats.skippedMx;

      metricSent.textContent = displaySent;
      metricRemaining.textContent = displayRemaining;
      metricSkipped.textContent = displaySkipped;
      metricFailed.textContent = status.stats.failed || 0;

      statSent.textContent = displaySent;
      statFailed.textContent = status.stats.failed || 0;
      statTotal.textContent = (allContacts && allContacts.length > 0) ? allContacts.length : (status.stats.sent + status.stats.failed + status.stats.skippedMx + status.remainingInQueue);

      if (status.deliveryRevision !== lastHistoryRevision) {
        lastHistoryRevision = status.deliveryRevision;
        loadHistory().then(() => applyFilter());
        if (activeTab === 'vaultTab') loadVaultData();
      }
    }

    // Update Results Log
    if (status.recentLogs && status.recentLogs.length > 0) {
      renderResultsLog(status.recentLogs);
    }
  }

  function renderResultsLog(results) {
    if (!results || results.length === 0) return;
    exportResultsBtn.disabled = false;

    const itemsHtml = results.map(r => {
      const isSent = r.status === 'sent';
      const statusClass = isSent ? 'sent' : 'failed';
      const labels = {
        sent: 'SMTP accepted', bounced: 'Bounced', skipped_invalid_domain: 'Skipped (invalid domain)',
        skipped_duplicate: 'Skipped (already contacted)', dry_run_sent: 'Simulated'
      };
      const statusLabel = labels[r.status] || 'Failed';

      return `
        <div class="log-entry ${statusClass}">
          <div>
            <div class="log-email">${escapeHtml(r.email)}</div>
            <div class="log-meta">
              ${r.name ? escapeHtml(r.name) : ''} 
              ${r.company ? '• ' + escapeHtml(r.company) : ''}
              ${r.timestamp ? '• ' + new Date(r.timestamp).toLocaleTimeString() : ''}
            </div>
            ${r.error ? `<div class="log-error-msg">${escapeHtml(r.error)}</div>` : ''}
          </div>
          <span class="log-status ${statusClass}">${statusLabel}</span>
        </div>
      `;
    }).join('');

    resultsLog.innerHTML = itemsHtml;
  }

  // Export Results
  exportResultsBtn.addEventListener('click', async () => {
    try {
      const res = await fetch(`${API_BASE}/api/history`);
      const data = await res.json();
      const logs = data.history || [];

      const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(logs, null, 2));
      const dlAnchor = document.createElement('a');
      dlAnchor.setAttribute('href', dataStr);
      dlAnchor.setAttribute('download', `outreach_results_${new Date().toISOString().slice(0, 10)}.json`);
      document.body.appendChild(dlAnchor);
      dlAnchor.click();
      dlAnchor.remove();
      showToast('Exported outreach history.', 'success');
    } catch (e) {
      showToast('Failed to export history: ' + e.message, 'error');
    }
  });

  clearResultsBtn.addEventListener('click', () => {
    resultsLog.innerHTML = `<div class="placeholder-log">Ready to send. Results will stream here in real-time.</div>`;
  });

  // -------------------------------------------------------------
  // 10. Toast Notification Helper
  // -------------------------------------------------------------
  let toastTimer = null;
  function showToast(msg, type = 'info') {
    clearTimeout(toastTimer);
    toast.textContent = msg;
    toast.className = `toast ${type}`;
    toast.classList.remove('hidden');

    toastTimer = setTimeout(() => {
      toast.classList.add('hidden');
    }, 4500);
  }

  function escapeHtml(val) {
    if (val === null || val === undefined) return '';
    if (typeof val === 'string') {
      return val
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    }
    if (Array.isArray(val)) {
      return val.map(escapeHtml).join(', ');
    }
    if (typeof val === 'object') {
      try {
        var extracted = val.name || val.label || val.title || val.raw || val.figure || val.summary || val.badge || JSON.stringify(val);
        if (typeof extracted === 'string') return escapeHtml(extracted);
        return escapeHtml(String(extracted));
      } catch (e) {
        return escapeHtml(String(val));
      }
    }
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  // -------------------------------------------------------------
  // 11. Source Document Vault Controller
  // -------------------------------------------------------------
  async function loadVaultData() {
    try {
      const res = await fetch(`${API_BASE}/api/campaign/vault`);
      const data = await res.json();
      if (!data.success) return;

      cachedVaultData = data.vault || [];
      if (vaultTotalBadge) vaultTotalBadge.textContent = data.totalDelivered || 0;
      if (vaultTotalDelivered) vaultTotalDelivered.textContent = data.totalDelivered || 0;
      if (vaultTotalDocs) vaultTotalDocs.textContent = data.totalDocuments || 0;

      const currentQuery = vaultSearchInput ? vaultSearchInput.value : '';
      renderVaultList(currentQuery);
    } catch (err) {
      console.error('Failed to load vault data:', err);
    }
  }

  function renderVaultList(searchQuery = '') {
    if (!vaultListContainer) return;
    const query = searchQuery.toLowerCase().trim();

    let filtered = cachedVaultData;
    if (query) {
      filtered = cachedVaultData.map(doc => {
        const matchingContacts = (doc.contacts || []).filter(c =>
          (c.name || '').toLowerCase().includes(query) ||
          (c.company || '').toLowerCase().includes(query) ||
          (c.email || '').toLowerCase().includes(query)
        );
        const matchesDocHeader = (doc.label || '').toLowerCase().includes(query) ||
                                (doc.filename || '').toLowerCase().includes(query);
        if (matchesDocHeader) return doc;
        if (matchingContacts.length > 0) {
          return { ...doc, contacts: matchingContacts };
        }
        return null;
      }).filter(Boolean);
    }

    if (!filtered || filtered.length === 0) {
      vaultListContainer.innerHTML = '<div class="empty-state">No matching documents or accepted sends found in the vault.</div>';
      return;
    }

    vaultListContainer.innerHTML = '';

    filtered.forEach((doc, idx) => {
      const card = document.createElement('div');
      card.className = `vault-doc-card ${idx === 0 ? 'expanded' : ''}`;

      const dateStr = doc.uploadedAt ? new Date(doc.uploadedAt).toLocaleDateString(undefined, {
        month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit'
      }) : 'Past batch';

      const contactsCount = (doc.contacts || []).length;
      const sentCount = doc.totalSent || contactsCount;

      card.innerHTML = `
        <div class="vault-card-header">
          <span class="vault-badge">${escapeHtml(doc.label || 'PDF')}</span>
          <div class="vault-title-wrap">
            <div class="vault-doc-title">${escapeHtml(doc.filename || 'HR Document')}</div>
            <div class="vault-doc-meta">${dateStr}</div>
          </div>
          <div class="vault-card-stats">
            <span class="vault-tag-sent">✅ ${sentCount} Sent</span>
            <span class="vault-tag-companies">🏢 ${doc.uniqueCompaniesCount || 0} Companies</span>
          </div>
          <span class="vault-chevron">▼</span>
        </div>
        <div class="vault-card-body">
          <div class="vault-table-wrap">
            <table class="vault-table">
              <thead>
                <tr>
                  <th>Status</th>
                  <th>Recruiter Name</th>
                  <th>Email</th>
                  <th>Company</th>
                  <th>SMTP accepted at</th>
                </tr>
              </thead>
              <tbody>
                ${(doc.contacts || []).map(c => `
                  <tr>
                    <td><span class="table-status-badge sent">Sent</span></td>
                    <td><strong>${escapeHtml(c.name || 'Hiring Manager')}</strong></td>
                    <td class="col-mono">${escapeHtml(c.email || '')}</td>
                    <td>${escapeHtml(c.company || '—')}</td>
                    <td>${c.timestamp ? new Date(c.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'SMTP accepted'}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;

      const header = card.querySelector('.vault-card-header');
      header.addEventListener('click', () => {
        card.classList.toggle('expanded');
      });

      vaultListContainer.appendChild(card);
    });
  }

  if (vaultSearchInput) {
    vaultSearchInput.addEventListener('input', (e) => {
      renderVaultList(e.target.value);
    });
  }

  if (refreshVaultBtn) {
    refreshVaultBtn.addEventListener('click', async () => {
      await loadVaultData();
      showToast('Vault refreshed!', 'info');
    });
  }

  // -------------------------------------------------------------
  // 12. Modular Post-Campaign Cleanup Modal
  // -------------------------------------------------------------
  function showCleanupModal() {
    if (cleanupModal) {
      cleanupModal.classList.remove('hidden');
    }
  }

  function hideCleanupModal() {
    if (cleanupModal) {
      cleanupModal.classList.add('hidden');
    }
  }

  if (cleanupDismissBtn) {
    cleanupDismissBtn.addEventListener('click', hideCleanupModal);
  }

  if (cleanupConfirmBtn) {
    cleanupConfirmBtn.addEventListener('click', async () => {
      const clearContacts = cleanupClearContactsCheckbox ? cleanupClearContactsCheckbox.checked : false;
      const clearResume = cleanupClearResumeCheckbox ? cleanupClearResumeCheckbox.checked : false;

      cleanupConfirmBtn.disabled = true;
      cleanupConfirmBtn.textContent = 'Cleaning Up...';

      try {
        const res = await fetch(`${API_BASE}/api/campaign/cleanup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clearContacts,
            clearResume,
            resetCampaignState: true
          })
        });
        const data = await res.json();
        if (data.success) {
          showToast('Clean up completed! Ready for your next HR list.', 'success');
          if (clearContacts) {
            allContacts = [];
            selectedContactEmails.clear();
            await loadSavedContacts();
          }
          if (clearResume) {
            if (removeFileBtn) removeFileBtn.click();
          }
          await loadVaultData();
          hideCleanupModal();
        } else {
          showToast(data.error || 'Cleanup failed.', 'error');
        }
      } catch (err) {
        showToast('Cleanup failed: ' + err.message, 'error');
      } finally {
        cleanupConfirmBtn.disabled = false;
        cleanupConfirmBtn.textContent = 'Apply Clean Up';
      }
    });
  }

  // -------------------------------------------------------------
  // 13. Autonomous 100% Hands-Free AI Outreach Controller
  // -------------------------------------------------------------
  const modeAutonomousBtn = document.getElementById('modeAutonomousBtn');
  const modeFollowUpsBtn = document.getElementById('modeFollowUpsBtn');
  const followUpsView = document.getElementById('followUpsView');
  const modeManualBtn = document.getElementById('modeManualBtn');
  const modeInboxBtn = document.getElementById('modeInboxBtn');
  const modeBouncesBtn = document.getElementById('modeBouncesBtn');
  const modeForeignBtn = document.getElementById('modeForeignBtn');
  const modeOpportunitiesBtn = document.getElementById('modeOpportunitiesBtn');
  const autonomousView = document.getElementById('autonomousView');
  const manualWorkspaceGrid = document.getElementById('manualWorkspaceGrid');
  const inboxView = document.getElementById('inboxView');
  const bouncesView = document.getElementById('bouncesView');
  const foreignView = document.getElementById('foreignView');
  const opportunitiesView = document.getElementById('opportunitiesView');
  const autoGoToInboxBtn = document.getElementById('autoGoToInboxBtn');

  const workspaceButtons = document.querySelectorAll('.header-mode-nav .mode-tab-btn');
  const workspaceMenuBtn = document.getElementById('workspaceMenuBtn');
  const workspaceViewName = document.getElementById('workspaceViewName');

  function setWorkspaceMenu(open, restoreFocus = false) {
    workspaceMenuBtn.setAttribute('aria-expanded', String(open));
    workspace.classList.toggle('workspace-menu-open', open);
    if (open) document.querySelector('.header-mode-nav [aria-current="page"]')?.focus();
    if (restoreFocus) workspaceMenuBtn.focus();
  }

  workspaceMenuBtn.addEventListener('click', () => {
    setWorkspaceMenu(workspaceMenuBtn.getAttribute('aria-expanded') !== 'true');
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && workspaceMenuBtn.getAttribute('aria-expanded') === 'true') {
      setWorkspaceMenu(false, true);
    }
  });
  document.querySelector('.header-mode-nav').addEventListener('click', event => {
    if (event.target.closest('.mode-tab-btn') && workspaceMenuBtn.getAttribute('aria-expanded') === 'true') {
      setWorkspaceMenu(false, true);
    }
  });

  function announceActiveView() {
    workspaceButtons.forEach(button => {
      if (button.classList.contains('active')) {
        button.setAttribute('aria-current', 'page');
        workspaceViewName.textContent = button.querySelector('.mode-tab-label').textContent;
      } else {
        button.removeAttribute('aria-current');
      }
    });
  }
  announceActiveView();

  function readStoredIds(key) {
    try {
      const ids = JSON.parse(localStorage.getItem(key));
      return new Set(Array.isArray(ids) ? ids : []);
    } catch {
      return new Set();
    }
  }

  function rememberIds(key, ids) {
    try {
      localStorage.setItem(key, JSON.stringify([...ids]));
    } catch {
      // Alerts remain tracked in memory when storage is unavailable.
    }
  }

  // Helper: hide all views
  function hideAllViews() {
    followUpsView.classList.add('hidden');
    if (autonomousView) autonomousView.classList.add('hidden');
    if (manualWorkspaceGrid) manualWorkspaceGrid.classList.add('hidden');
    if (inboxView) inboxView.classList.add('hidden');
    if (bouncesView) bouncesView.classList.add('hidden');
    if (foreignView) {
      foreignView.classList.add('hidden');
      foreignView.style.display = '';
    }
    if (opportunitiesView) {
      opportunitiesView.classList.add('hidden');
      opportunitiesView.style.display = '';
    }
    [modeAutonomousBtn, modeManualBtn, modeFollowUpsBtn, modeInboxBtn, modeBouncesBtn, modeForeignBtn, modeOpportunitiesBtn].forEach(b => b && b.classList.remove('active'));
  }

  // Helper to ensure Lucide vector icons are rendered
  function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }

  // Initial icon rendering
  refreshIcons();
  document.querySelector('script[src*="unpkg.com/lucide"]')?.addEventListener('load', refreshIcons, { once: true });

  // Mode Switcher (Autonomous AI, Manual Campaign, Recruiter Responses, Bounce Cleaner, Foreign Targets, Opportunity Radar)
  function switchToMode(mode) {
    hideAllViews();
    if (mode === 'autonomous') {
      if (modeAutonomousBtn) modeAutonomousBtn.classList.add('active');
      if (autonomousView) autonomousView.classList.remove('hidden');
    } else if (mode === 'manual') {
      if (modeManualBtn) modeManualBtn.classList.add('active');
      if (manualWorkspaceGrid) manualWorkspaceGrid.classList.remove('hidden');
    } else if (mode === 'follow-ups') {
      modeFollowUpsBtn.classList.add('active');
      followUpsView.classList.remove('hidden');
      loadFollowUps();
    } else if (mode === 'inbox') {
      if (modeInboxBtn) modeInboxBtn.classList.add('active');
      if (inboxView) inboxView.classList.remove('hidden');
      loadInboxResponses();
    } else if (mode === 'bounces') {
      if (modeBouncesBtn) modeBouncesBtn.classList.add('active');
      if (bouncesView) bouncesView.classList.remove('hidden');
      loadBounceScanner();
    } else if (mode === 'foreign') {
      if (modeForeignBtn) modeForeignBtn.classList.add('active');
      if (foreignView) foreignView.classList.remove('hidden');
      loadForeignCompanies();
    } else if (mode === 'opportunities') {
      if (modeOpportunitiesBtn) modeOpportunitiesBtn.classList.add('active');
      if (opportunitiesView) opportunitiesView.classList.remove('hidden');
      loadOpportunities();
      loadHiringScans();
    }
    announceActiveView();
    setTimeout(refreshIcons, 30);
  }

  if (modeAutonomousBtn) modeAutonomousBtn.addEventListener('click', () => switchToMode('autonomous'));
  if (modeManualBtn) modeManualBtn.addEventListener('click', () => switchToMode('manual'));
  modeFollowUpsBtn.addEventListener('click', () => switchToMode('follow-ups'));
  if (modeInboxBtn) modeInboxBtn.addEventListener('click', () => switchToMode('inbox'));
  if (modeBouncesBtn) modeBouncesBtn.addEventListener('click', () => switchToMode('bounces'));
  if (modeForeignBtn) modeForeignBtn.addEventListener('click', () => switchToMode('foreign'));
  if (modeOpportunitiesBtn) modeOpportunitiesBtn.addEventListener('click', () => switchToMode('opportunities'));
  if (autoGoToInboxBtn) autoGoToInboxBtn.addEventListener('click', () => switchToMode('inbox'));

  const followUpList = document.getElementById('followUpsList');
  const followUpSummary = document.getElementById('followUpsSummary');
  const followUpFilter = document.getElementById('followUpFilter');
  const followUpRefresh = document.getElementById('refreshFollowUps');
  let followUpData = null;
  let followUpBusy = false;

  function renderFollowUps() {
    if (!followUpData) return;
    const { items, today } = followUpData;
    const dueCount = items.filter(item => item.due).length;
    const filter = followUpFilter.value;
    const visible = items.filter(item => filter === 'all' || (filter === 'due' ? item.due : !item.due));
    const labels = { reply: 'Recruiter reply', outreach: 'Outreach', application: 'Application', deadline: 'Saved listing' };
    followUpSummary.textContent = `${dueCount} due · ${items.length - dueCount} upcoming`;
    followUpList.innerHTML = visible.length
      ? visible.map(item => `<article class="follow-up-item" data-follow-up="${escapeHtml(item.id)}">
          <div class="follow-up-item-text">
            <span class="follow-up-tag ${item.due ? 'follow-up-due' : ''}">${labels[item.kind]}</span>
            <h2>${escapeHtml(item.title)}</h2>
            <p>${escapeHtml(item.description)}</p>
            <p>${item.due ? 'Due' : 'Scheduled'} <time datetime="${escapeHtml(item.dueOn)}">${escapeHtml(item.dueOn)}</time></p>
          </div>
          <div class="follow-up-actions">
            ${item.kind === 'reply' ? '<button type="button" class="btn-secondary" data-mode="inbox">Open inbox</button>' : ''}
            <form class="follow-up-date">
              <input type="date" required min="${escapeHtml(today)}" aria-label="New follow-up date">
              <button type="submit" class="btn-secondary">Reschedule</button>
            </form>
            <button type="button" class="btn-primary" data-follow-up-done>Mark done</button>
          </div>
        </article>`).join('')
      : '<p class="radar-empty-state">' + (items.length ? 'No follow-ups match this filter.' : 'You’re caught up.') + '</p>';
  }

  async function loadFollowUps(update = null) {
    if (followUpBusy) return;
    followUpBusy = true;
    followUpRefresh.disabled = true;
    if (!followUpData) followUpSummary.textContent = 'Loading follow-ups…';
    try {
      const options = update ? {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(update)
      } : {};
      const response = await fetch(`${API_BASE}/api/follow-ups`, options);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load follow-ups.');
      followUpData = data;
      renderFollowUps();
      if (update) showToast(update.action === 'done' ? 'Follow-up marked done.' : 'Follow-up rescheduled.', 'success');
    } catch (error) {
      if (!followUpData) followUpSummary.textContent = 'Could not load follow-ups. Try Refresh.';
      if (update) showToast(error.message, 'error');
    } finally {
      followUpBusy = false;
      followUpRefresh.disabled = false;
    }
  }

  followUpFilter.addEventListener('change', renderFollowUps);
  followUpRefresh.addEventListener('click', () => loadFollowUps());
  followUpList.addEventListener('click', event => {
    const button = event.target.closest('[data-follow-up-done]');
    if (!button) return;
    loadFollowUps({ id: button.closest('[data-follow-up]').dataset.followUp, action: 'done' });
  });
  followUpList.addEventListener('submit', event => {
    event.preventDefault();
    const form = event.target;
    loadFollowUps({
      id: form.closest('[data-follow-up]').dataset.followUp, action: 'reschedule',
      dueOn: form.querySelector('input').value
    });
  });

  // Also handle data-mode="inbox" clicks from VIP popup
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mode]');
    if (btn) switchToMode(btn.getAttribute('data-mode'));
  });


  // Autonomous Resume Upload
  const autoChangeResumeBtn = document.getElementById('autoChangeResumeBtn');
  const autoResumeFileInput = document.getElementById('autoResumeFileInput');
  if (autoChangeResumeBtn && autoResumeFileInput) {
    autoChangeResumeBtn.addEventListener('click', () => autoResumeFileInput.click());
    autoResumeFileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        handleResumeSelection(e.target.files[0]);
      }
    });
  }

  // Pitch Collapsible Toggle
  const autoTogglePitchBtn = document.getElementById('autoTogglePitchBtn');
  const autoPitchBody = document.getElementById('autoPitchBody');
  const autoPitchArrow = document.getElementById('autoPitchArrow');
  if (autoTogglePitchBtn && autoPitchBody && autoPitchArrow) {
    autoTogglePitchBtn.addEventListener('click', () => {
      const collapsed = autoPitchBody.classList.toggle('hidden');
      autoPitchArrow.classList.toggle('open', !collapsed);
      autoTogglePitchBtn.setAttribute('aria-expanded', String(!collapsed));
    });
  }

  // Autonomous Form Controls
  const autoLocationSelect = document.getElementById('autoLocationSelect');
  const autoBatchSizeInput = document.getElementById('autoBatchSizeInput');
  const autoPauseMinutesSelect = document.getElementById('autoPauseMinutesSelect');
  const autoSenderName = document.getElementById('autoSenderName');
  const autoSubject = document.getElementById('autoSubject');
  const autoMessage = document.getElementById('autoMessage');

  // Autonomous Actions & Badges
  const startAutonomousBtn = document.getElementById('startAutonomousBtn');
  const startAutonomousBtnLabel = document.getElementById('startAutonomousBtnLabel');
  const pauseAutonomousBtn = document.getElementById('pauseAutonomousBtn');
  const skipBreakAutonomousBtn = document.getElementById('skipBreakAutonomousBtn');
  const stopAutonomousBtn = document.getElementById('stopAutonomousBtn');

  const autoStatusBadge = document.getElementById('autoStatusBadge');
  const autoStatusText = document.getElementById('autoStatusText');
  const autoClockCard = document.getElementById('autoClockCard');
  const autoClockBadge = document.getElementById('autoClockBadge');
  const autoClockTimer = document.getElementById('autoClockTimer');
  const autoClockSub = document.getElementById('autoClockSub');

  // Dual Stream Metric Displays
  const autoMetricIndiaSent = document.getElementById('autoMetricIndiaSent');
  const autoIndiaSlash = document.getElementById('autoIndiaSlash');
  const autoIndiaPct = document.getElementById('autoIndiaPct');
  const autoIndiaProgressFill = document.getElementById('autoIndiaProgressFill');
  const autoIndiaRemaining = document.getElementById('autoIndiaRemaining');
  const autoIndiaLimitBadge = document.getElementById('autoIndiaLimitBadge');

  const autoMetricForeignSent = document.getElementById('autoMetricForeignSent');
  const autoForeignSlash = document.getElementById('autoForeignSlash');
  const autoForeignPct = document.getElementById('autoForeignPct');
  const autoForeignProgressFill = document.getElementById('autoForeignProgressFill');
  const autoForeignRemaining = document.getElementById('autoForeignRemaining');
  const autoForeignLimitBadge = document.getElementById('autoForeignLimitBadge');
  const autoBatchProgressFill = document.getElementById('autoBatchProgressFill');

  // Autonomous Metric Displays
  const autoMetricSentToday = document.getElementById('autoMetricSentToday');
  const autoDailyProgressFill = document.getElementById('autoDailyProgressFill');
  const autoMetricBatchProgress = document.getElementById('autoMetricBatchProgress');
  const autoMetricBatchLimit = document.getElementById('autoMetricBatchLimit');
  const autoMetricBatchSub = document.getElementById('autoMetricBatchSub');
  const autoMetricLifetimeDelivered = document.getElementById('autoMetricLifetimeDelivered');
  const autoMetricLifetimeFiltered = document.getElementById('autoMetricLifetimeFiltered');

  // Autonomous Live Terminal
  const autoTerminalBody = document.getElementById('autoTerminalBody');
  const autoTerminalScrollCheck = document.getElementById('autoTerminalScrollCheck');
  const clearAutoTerminalBtn = document.getElementById('clearAutoTerminalBtn');

  let lastRenderedLiveLogCount = 0;

  // Start Autonomous Outreach
  if (startAutonomousBtn) {
    startAutonomousBtn.addEventListener('click', async () => {
      try {
        const formData = new FormData();
        if (resumeFile) {
          formData.append('resume', resumeFile);
        }
        formData.append('senderName', (autoSenderName ? autoSenderName.value : '') || 'Ketan Tiwari');
        formData.append('subject', (autoSubject ? autoSubject.value : '') || 'Software & AI Intern - Ketan Tiwari - {{company}}');
        formData.append('message', (autoMessage ? autoMessage.value : '') || '');
        formData.append('batchSize', (autoBatchSizeInput ? autoBatchSizeInput.value : '') || 60);
        const pMin = autoPauseMinutesSelect ? autoPauseMinutesSelect.value : '0';
        formData.append('pauseMinutes', (pMin !== '' && !isNaN(pMin)) ? pMin : '0');
        formData.append('location', (autoLocationSelect ? autoLocationSelect.value : '') || 'all');
        const isDryRun = autoDryRunCheckbox ? autoDryRunCheckbox.checked : false;
        formData.append('dryRun', isDryRun);
        const approved = await showCampaignReview({
          audience: autoLocationSelect.selectedOptions[0]?.textContent,
          batchSize: formData.get('batchSize'), pauseMinutes: formData.get('pauseMinutes'), dryRun: isDryRun
        });
        if (!approved) return;
        startAutonomousBtn.disabled = true;
        if (startAutonomousBtnLabel) startAutonomousBtnLabel.textContent = 'Starting campaign…';


        const res = await fetch(`${API_BASE}/api/autonomous/start`, {
          method: 'POST',
          body: formData
        });
        const data = await res.json();
        if (data.success) {
          showToast(data.message, 'success');
          syncAutonomousStatus(data.status);
        } else {
          showToast(data.error || 'Failed to start autonomous engine.', 'error');
          startAutonomousBtn.disabled = false;
          if (startAutonomousBtnLabel) startAutonomousBtnLabel.textContent = 'Start campaign';
        }
      } catch (err) {
        showToast('Autonomous start failed: ' + err.message, 'error');
        startAutonomousBtn.disabled = false;
        if (startAutonomousBtnLabel) startAutonomousBtnLabel.textContent = 'Start campaign';
      }
    });
  }

  // Pause
  if (pauseAutonomousBtn) {
    pauseAutonomousBtn.addEventListener('click', async () => {
      try {
        const res = await fetch(`${API_BASE}/api/autonomous/pause`, { method: 'POST' });
        const data = await res.json();
        if (data.success) {
          showToast('Autonomous engine paused.', 'info');
          syncAutonomousStatus(data.status);
        }
      } catch (e) {
        showToast(e.message, 'error');
      }
    });
  }

  // Skip Break & Send Now / Resume
  if (skipBreakAutonomousBtn) {
    skipBreakAutonomousBtn.addEventListener('click', async () => {
      try {
        const res = await fetch(`${API_BASE}/api/autonomous/resume`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ immediate: true })
        });
        const data = await res.json();
        if (data.success) {
          showToast('Triggering next batch immediately!', 'success');
          syncAutonomousStatus(data.status);
        }
      } catch (e) {
        showToast(e.message, 'error');
      }
    });
  }

  // Stop Engine
  if (stopAutonomousBtn) {
    stopAutonomousBtn.addEventListener('click', async () => {
      if (!confirm('Are you sure you want to stop the autonomous engine?')) return;
      try {
        const res = await fetch(`${API_BASE}/api/autonomous/stop`, { method: 'POST' });
        const data = await res.json();
        if (data.success) {
          showToast('Autonomous engine stopped.', 'info');
          syncAutonomousStatus(data.status);
        }
      } catch (e) {
        showToast(e.message, 'error');
      }
    });
  }

  // Clear Terminal
  if (clearAutoTerminalBtn && autoTerminalBody) {
    clearAutoTerminalBtn.addEventListener('click', () => {
      autoTerminalBody.innerHTML = '<div class="terminal-line terminal-dim">[TERMINAL CLEARED] Standing by for new events...</div>';
      lastRenderedLiveLogCount = 0;
    });
  }

  // Poll Autonomous Status
  async function pollAutonomousStatus() {
    try {
      const res = await fetch(`${API_BASE}/api/autonomous/status`);
      const status = await res.json();
      syncAutonomousStatus(status);
    } catch (e) {}
  }

  function syncAutonomousStatus(status) {
    if (!status) return;

    // 1. Status Badge & Action Controls
    if (autoStatusBadge) autoStatusBadge.className = `auto-status-badge ${status.status}`;
    const isRunning = status.status === 'running_batch';
    const isWaiting = status.status === 'waiting_pause';
    const isPaused = status.status === 'paused';
    const isLimitReached = status.status === 'daily_limit_reached';

    if (isRunning) {
      if (startAutonomousBtn) startAutonomousBtn.disabled = true;
      if (startAutonomousBtnLabel) startAutonomousBtnLabel.textContent = `🚀 Running Batch ${status.currentBatch}...`;
      if (autoStatusText) autoStatusText.textContent = `Batch ${status.currentBatch}: Dispatched ${status.sentInCurrentBatch}/${status.batchSize} verified emails`;
      if (pauseAutonomousBtn) {
        pauseAutonomousBtn.classList.remove('hidden');
        pauseAutonomousBtn.textContent = '⏸ Pause';
      }
      if (skipBreakAutonomousBtn) skipBreakAutonomousBtn.classList.add('hidden');
      if (stopAutonomousBtn) stopAutonomousBtn.classList.remove('hidden');
      if (autoClockCard) autoClockCard.classList.add('hidden');
    } else if (isWaiting) {
      const actualSent = status.sentInCurrentBatch ?? status.batchSize;
      const isShortRetry = status.pauseMinutes <= 1 && actualSent < (status.batchSize || 60);
      if (startAutonomousBtn) startAutonomousBtn.disabled = true;
      if (status.waitingForLeads) {
        if (startAutonomousBtnLabel) startAutonomousBtnLabel.textContent = 'Finding verified leads…';
        if (autoStatusText) autoStatusText.textContent = 'Sending resumes as soon as a verified lead is ready.';
        if (autoClockBadge) autoClockBadge.textContent = 'Finding verified leads';
      } else if (isShortRetry) {
        if (startAutonomousBtnLabel) startAutonomousBtnLabel.textContent = `⚡ Refilling Queue...`;
        if (autoStatusText) autoStatusText.textContent = `Batch ${status.currentBatch} ended early (${actualSent}/${status.batchSize} sent) — Refilling queue, retrying in 60s...`;
        if (autoClockBadge) autoClockBadge.textContent = `⚡ REFILLING QUEUE — RETRY IN 60s`;
      } else {
        if (startAutonomousBtnLabel) startAutonomousBtnLabel.textContent = `☕ Cooldown Active (${status.pauseMinutes}m)`;
        if (autoStatusText) autoStatusText.textContent = `Batch ${status.currentBatch} Complete (${actualSent}/${status.batchSize} sent)! Preparing next batch...`;
        if (autoClockBadge) autoClockBadge.textContent = `🚀 PREPARING BATCH ${status.currentBatch + 1}`;
      }
      if (pauseAutonomousBtn) {
        pauseAutonomousBtn.classList.remove('hidden');
        pauseAutonomousBtn.textContent = '⏸ Pause';
      }
      if (skipBreakAutonomousBtn) {
        skipBreakAutonomousBtn.classList.remove('hidden');
        skipBreakAutonomousBtn.textContent = status.waitingForLeads ? 'Check queue now' : 'Skip break';
      }
      if (stopAutonomousBtn) stopAutonomousBtn.classList.remove('hidden');
      if (autoClockCard) autoClockCard.classList.remove('hidden');

      const mins = Math.max(0, Math.floor(status.secondsUntilNext / 60));
      const secs = Math.max(0, status.secondsUntilNext % 60);
      if (status.waitingForLeads) {
        if (autoClockTimer) autoClockTimer.textContent = 'Searching';
        if (autoClockSub) autoClockSub.textContent = 'Verified leads go straight into the send queue.';
      } else if (status.secondsUntilNext <= 0) {
        if (autoClockTimer) autoClockTimer.textContent = '🚀 Preparing...';
        if (autoClockSub) {
          autoClockSub.textContent = `Batch cooldown finished! Autonomously fetching fresh HR leads & validating DNS... Batch ${status.currentBatch + 1 || ''} starting!`;
        }
      } else {
        if (autoClockTimer) autoClockTimer.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
        if (autoClockSub) {
          autoClockSub.textContent = isShortRetry
            ? `Queue exhausted in last batch. Discovering fresh targets now... Next attempt in ${mins}m ${String(secs).padStart(2, '0')}s.`
            : `Auto-checking Gmail for bounces via IMAP... Next batch of ${status.batchSize || 60} emails will dispatch automatically.`;
        }
      }
    } else if (isPaused) {
      if (startAutonomousBtn) startAutonomousBtn.disabled = false;
      if (startAutonomousBtnLabel) startAutonomousBtnLabel.textContent = 'Start campaign';
      if (autoStatusText) autoStatusText.textContent = 'Engine Paused';
      if (pauseAutonomousBtn) pauseAutonomousBtn.classList.add('hidden');
      if (skipBreakAutonomousBtn) {
        skipBreakAutonomousBtn.classList.remove('hidden');
        skipBreakAutonomousBtn.textContent = '▶️ Resume Outreach';
      }
      if (stopAutonomousBtn) stopAutonomousBtn.classList.remove('hidden');
      if (autoClockCard) autoClockCard.classList.add('hidden');
    } else if (isLimitReached) {
      const limit = status.dailyLimit ?? 0;
      if (startAutonomousBtn) startAutonomousBtn.disabled = true;
      const limitLabel = status.limitReason === 'gmail_sender_limit' ? 'Gmail limit · Waiting for available sender' : status.limitReason === 'rolling_quota' ? 'Rolling 24-hour limit reached' : 'Daily safe limit reached';
      if (startAutonomousBtnLabel) startAutonomousBtnLabel.textContent = `${limitLabel} (${status.sentToday || 0}/${limit})`;
      if (autoStatusText) autoStatusText.textContent = `${limitLabel} (${status.sentToday || 0}/${limit})`;
      if (pauseAutonomousBtn) pauseAutonomousBtn.classList.add('hidden');
      if (skipBreakAutonomousBtn) skipBreakAutonomousBtn.classList.add('hidden');
      if (stopAutonomousBtn) stopAutonomousBtn.classList.add('hidden');
      if (autoClockCard) autoClockCard.classList.add('hidden');
    } else {
      // idle, completed, stopped
      if (startAutonomousBtn) startAutonomousBtn.disabled = false;
      if (startAutonomousBtnLabel) startAutonomousBtnLabel.textContent = 'Start campaign';
      if (autoStatusText) {
        autoStatusText.textContent = status.status === 'completed'
          ? 'Completed'
          : (status.status === 'stopped' ? 'Stopped' : 'Idle');
      }
      if (pauseAutonomousBtn) pauseAutonomousBtn.classList.add('hidden');
      if (skipBreakAutonomousBtn) skipBreakAutonomousBtn.classList.add('hidden');
      if (stopAutonomousBtn) stopAutonomousBtn.classList.add('hidden');
      if (autoClockCard) autoClockCard.classList.add('hidden');
    }

    // 2. Metrics & Dual Progress Bars
    const limitIndia = status.dailyLimitIndia ?? 0;
    const limitForeign = status.dailyLimitForeign ?? 0;
    const limitTotal = status.dailyLimit ?? (limitIndia + limitForeign);

    const sentIndia = status.sentTodayIndia || 0;
    const sentForeign = status.sentTodayForeign || 0;
    const sentTotal = status.sentToday || (sentIndia + sentForeign);

    // India Quota Updates
    if (autoMetricIndiaSent) autoMetricIndiaSent.textContent = sentIndia;
    if (autoIndiaSlash) autoIndiaSlash.textContent = `/ ${limitIndia} sent`;
    if (autoIndiaLimitBadge) autoIndiaLimitBadge.textContent = `Daily Goal: ${limitIndia}`;
    const pctIndia = limitIndia ? Math.min(100, Math.round((sentIndia / limitIndia) * 100)) : 0;
    if (autoIndiaPct) autoIndiaPct.textContent = `${pctIndia}%`;
    if (autoIndiaProgressFill) autoIndiaProgressFill.style.width = `${pctIndia}%`;
    if (autoIndiaRemaining) autoIndiaRemaining.textContent = `${Math.max(0, limitIndia - sentIndia)} remaining`;

    // Foreign Quota Updates
    if (autoMetricForeignSent) autoMetricForeignSent.textContent = sentForeign;
    if (autoForeignSlash) autoForeignSlash.textContent = `/ ${limitForeign} sent`;
    if (autoForeignLimitBadge) autoForeignLimitBadge.textContent = `Daily Goal: ${limitForeign}`;
    const pctForeign = limitForeign ? Math.min(100, Math.round((sentForeign / limitForeign) * 100)) : 0;
    if (autoForeignPct) autoForeignPct.textContent = `${pctForeign}%`;
    if (autoForeignProgressFill) autoForeignProgressFill.style.width = `${pctForeign}%`;
    if (autoForeignRemaining) autoForeignRemaining.textContent = `${Math.max(0, limitForeign - sentForeign)} remaining`;

    // Total Daily Quota
    if (autoMetricSentToday) autoMetricSentToday.textContent = sentTotal;
    const autoDailyLimitBadge = document.getElementById('autoDailyLimitBadge');
    if (autoDailyLimitBadge) autoDailyLimitBadge.textContent = `${limitTotal} Max`;
    const autoDailySlash = document.getElementById('autoDailySlash');
    if (autoDailySlash) autoDailySlash.textContent = `/ ${limitTotal}`;
    if (autoDailyProgressFill) {
      const pct = limitTotal ? Math.min(100, Math.round((sentTotal / limitTotal) * 100)) : 0;
      autoDailyProgressFill.style.width = `${pct}%`;
    }

    // Current Batch Progress
    const curBatchSent = status.sentInCurrentBatch || 0;
    const batchTarget = status.batchSize || 60;
    if (autoMetricBatchProgress) autoMetricBatchProgress.textContent = curBatchSent;
    if (autoMetricBatchLimit) autoMetricBatchLimit.textContent = `Target: ${batchTarget}`;
    const autoMetricBatchSlash = document.getElementById('autoMetricBatchSlash');
    if (autoMetricBatchSlash) autoMetricBatchSlash.textContent = `/ ${batchTarget}`;
    if (autoBatchProgressFill) {
      const batchPct = Math.min(100, Math.round((curBatchSent / batchTarget) * 100));
      autoBatchProgressFill.style.width = `${batchPct}%`;
    }
    if (autoMetricBatchSub) {
      autoMetricBatchSub.textContent = status.currentBatch ? `Batch ${status.currentBatch}` : 'No active batch';
    }
    if (autoMetricLifetimeDelivered) autoMetricLifetimeDelivered.textContent = (status.lifetimeSent || 0).toLocaleString();
    if (autoMetricLifetimeFiltered) autoMetricLifetimeFiltered.textContent = (status.bouncedAttempts || 0).toLocaleString();

    if (Array.isArray(status.senderAccounts)) renderSenders(status.senderAccounts, limitTotal);

    // Alert popup when the new batch transition is reached
    if (status.newBatchAlert && status.newBatchAlert.triggered && window.__lastAlertedBatch !== status.newBatchAlert.timestamp) {
      window.__lastAlertedBatch = status.newBatchAlert.timestamp;
      setTimeout(() => {
        alert(status.newBatchAlert.message);
      }, 100);
      showToast('Engine Auto-Paused: Ready for Monday morning!', 'warning');
    }

    // 3. Stream Live Terminal Logs
    if (status.liveLogs && status.liveLogs.length > 0) {
      renderLiveTerminalLogs(status.liveLogs);
    }
  }

  function renderLiveTerminalLogs(logs) {
    if (!autoTerminalBody) return;
    if (logs.length === lastRenderedLiveLogCount) return;
    lastRenderedLiveLogCount = logs.length;

    const html = logs.map(l => {
      const timeStr = l.timestamp ? new Date(l.timestamp).toLocaleTimeString() : '';
      let tagClass = 'terminal-tag-sent';
      if (l.tag === 'VERIFY') tagClass = 'terminal-tag-verify';
      else if (l.tag === 'SKIP' || l.tag === 'SUPPRESS') tagClass = 'terminal-tag-skip';
      else if (l.tag === 'DEFER') tagClass = 'terminal-tag-break';
      else if (l.tag === 'DRY-RUN') tagClass = 'terminal-tag-verify';
      else if (l.tag === 'BREAK') tagClass = 'terminal-tag-break';
      else if (l.tag === 'SYNC') tagClass = 'terminal-tag-sync';
      else if (l.tag === 'LIMIT' || l.tag === 'FAIL' || l.tag === 'ERROR') tagClass = 'terminal-tag-limit';

      return `<div class="terminal-line"><span class="terminal-time">[${timeStr}]</span> <span class="${tagClass}">[${escapeHtml(l.tag)}]</span> ${escapeHtml(l.message)}</div>`;
    }).join('');

    autoTerminalBody.innerHTML = html;
    if (autoTerminalScrollCheck && autoTerminalScrollCheck.checked) {
      autoTerminalBody.scrollTop = autoTerminalBody.scrollHeight;
    }
  }

  // -------------------------------------------------------------
  // 14. Recruiter Response Radar & Inbox Classifier Controller
  // -------------------------------------------------------------
  const navGenuineBadge = document.getElementById('navGenuineBadge');
  const syncInboxBtn = document.getElementById('syncInboxBtn');
  const syncInboxBtnText = document.getElementById('syncInboxBtnText');
  const inboxLastSyncedLabel = document.getElementById('inboxLastSyncedLabel');
  const statGenuineCount = document.getElementById('statGenuineCount');
  const statAutomatedCount = document.getElementById('statAutomatedCount');
  const statBouncesFiltered = document.getElementById('statBouncesFiltered');
  const cardFilterGenuine = document.getElementById('cardFilterGenuine');
  const cardFilterAutomated = document.getElementById('cardFilterAutomated');
  const tabNavAll = document.getElementById('tabNavAll');
  const tabNavGenuine = document.getElementById('tabNavGenuine');
  const tabNavAutomated = document.getElementById('tabNavAutomated');
  const countBadgeAll = document.getElementById('countBadgeAll');
  const countBadgeGenuine = document.getElementById('countBadgeGenuine');
  const countBadgeAutomated = document.getElementById('countBadgeAutomated');
  const inboxSearchInput = document.getElementById('inboxSearchInput');
  const autoAlertTitle = document.getElementById('autoAlertTitle');
  const autoAlertSub = document.getElementById('autoAlertSub');

  // Unified Full-Width Email List Elements
  const singleListViewContainer = document.getElementById('singleListViewContainer');
  const responsesList = document.getElementById('responsesList');
  const inboxListSummary = document.getElementById('inboxListSummary');

  // Detail Modal Elements (Fallback)
  const inboxDetailModal = document.getElementById('inboxDetailModal');
  const closeInboxModalBtn = document.getElementById('closeInboxModalBtn');
  const modalTagPill = document.getElementById('modalTagPill');
  const modalPriorityPill = document.getElementById('modalPriorityPill');
  const modalSubject = document.getElementById('modalSubject');
  const modalCompany = document.getElementById('modalCompany');
  const modalSender = document.getElementById('modalSender');
  const modalDate = document.getElementById('modalDate');
  const modalMessageContent = document.getElementById('modalMessageContent');
  const modalCopyEmailBtn = document.getElementById('modalCopyEmailBtn');
  const modalOpenGmailBtn = document.getElementById('modalOpenGmailBtn');

  let currentInboxResponses = { genuine: [], automated: [] };
  let currentActiveInboxTab = 'all'; // Default to 'all' so all emails appear right away
  let currentActiveAccountFilter = 'all';
  let activeModalEmail = '';
  let activeExpandedCardId = null;
  let currentOpenItem = null;
  const inboxPageSize = 30;
  let inboxVisibleLimit = inboxPageSize;
  let inboxRequestVersion = 0;
  const inboxLoadMore = document.getElementById('inboxLoadMore');
  const inboxSyncNotice = document.getElementById('inboxSyncNotice');

  function inboxItemKey(item) {
    return JSON.stringify([receivedInbox(item).toLowerCase(), item.id || item.messageId || [item.senderEmail, item.subject, item.date]]);
  }

  function inboxSyncMessage(message) {
    inboxSyncNotice.textContent = message;
    inboxSyncNotice.hidden = !message;
  }

  function mailboxSyncResult(data) {
    if (!data.sync || data.sync.completed === data.sync.attempted) return '';
    const failed = Object.values(data.stats?.accounts || {}).filter(account => account.error).map(account => account.user);
    return `Synced ${data.sync.completed} of ${data.sync.attempted} mailboxes. Saved messages are available.` +
      (failed.length ? ` Could not sync ${failed.join(', ')}.` : '');
  }

  // DOM Elements for Live Large Scrollable Reader Pane
  const inboxActiveReaderPane = document.getElementById('inboxActiveReaderPane');
  const readerAccountBadge = document.getElementById('readerAccountBadge');
  const readerCategoryPill = document.getElementById('readerCategoryPill');
  const readerPriorityPill = document.getElementById('readerPriorityPill');
  const readerDate = document.getElementById('readerDate');
  const readerCompany = document.getElementById('readerCompany');
  const readerSender = document.getElementById('readerSender');
  const readerSubject = document.getElementById('readerSubject');
  const readerBodyContainer = document.getElementById('readerBodyContainer');
  const readerBodyText = document.getElementById('readerBodyText');
  const readerBodyHtml = document.getElementById('readerBodyHtml');
  const readerReplyGmailBtn = document.getElementById('readerReplyGmailBtn');
  const readerCopyEmailBtn = document.getElementById('readerCopyEmailBtn');
  const readerCopySubjectBtn = document.getElementById('readerCopySubjectBtn');
  const closeReaderPaneBtn = document.getElementById('closeReaderPaneBtn');
  const readerCloseBottomBtn = document.getElementById('readerCloseBottomBtn');

  // 5-Minute Auto-Sync State
  let isAutoSyncActive = true;
  let autoSyncRemainingSeconds = 300; // 5 minutes (300 seconds)
  let isSyncingInProgress = false;

  // DOM Elements for Pagination & Auto-Sync
  const autoSyncStatusBox = document.getElementById('autoSyncStatusBox');
  const autoSyncDot = document.getElementById('autoSyncDot');
  const autoSyncStateText = document.getElementById('autoSyncStateText');
  const autoSyncCountdownLabel = document.getElementById('autoSyncCountdownLabel');
  const toggleAutoSyncBtn = document.getElementById('toggleAutoSyncBtn');
  const toggleAutoSyncBtnText = document.getElementById('toggleAutoSyncBtnText');

  const pageRangeStart = document.getElementById('pageRangeStart');
  const pageRangeEnd = document.getElementById('pageRangeEnd');
  const pageTotalCount = document.getElementById('pageTotalCount');
  const prevPageBtn = document.getElementById('prevPageBtn');
  const nextPageBtn = document.getElementById('nextPageBtn');
  const pagePillsTop = document.getElementById('pagePillsTop');
  const pageSizeSelect = document.getElementById('pageSizeSelect');

  const footerCurrentPage = document.getElementById('footerCurrentPage');
  const footerTotalPages = document.getElementById('footerTotalPages');
  const footerPrevPageBtn = document.getElementById('footerPrevPageBtn');
  const footerNextPageBtn = document.getElementById('footerNextPageBtn');
  const pagePillsBottom = document.getElementById('pagePillsBottom');

  function getAccountBadgeHtml(account) {
    const acc = (account || '').toLowerCase();
    let cls = 'acc-tiwari';
    const label = (account || '').split('@')[0] || 'Unknown mailbox';
    if (acc.includes('2') || acc.includes('creative')) {
      cls = 'acc-creative';
    } else if (acc.includes('3') || acc.includes('devil')) {
      cls = 'acc-devil';
    } else if (acc.includes('4') || acc.includes('181')) {
      cls = 'acc-ketan181';
    }
    return `<span class="badge-account-pill ${cls}">${escapeHtml(label)}</span>`;
  }

  function formatSyncTime(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function updateAutoSyncUI() {
    if (autoSyncCountdownLabel) {
      autoSyncCountdownLabel.innerHTML = `Next sync in: <strong>${formatSyncTime(autoSyncRemainingSeconds)}</strong>`;
    }
    if (autoSyncDot) {
      if (!isAutoSyncActive) {
        autoSyncDot.className = 'auto-sync-indicator dot-paused';
      } else if (isSyncingInProgress) {
        autoSyncDot.className = 'auto-sync-indicator dot-syncing';
      } else {
        autoSyncDot.className = 'auto-sync-indicator dot-active';
      }
    }
    if (autoSyncStateText) {
      if (!isAutoSyncActive) {
        autoSyncStateText.textContent = 'PAUSED';
        autoSyncStateText.className = 'auto-sync-status-text paused';
      } else if (isSyncingInProgress) {
        autoSyncStateText.textContent = 'SYNCING...';
        autoSyncStateText.className = 'auto-sync-status-text';
      } else {
        autoSyncStateText.textContent = 'ACTIVE';
        autoSyncStateText.className = 'auto-sync-status-text';
      }
    }
    if (toggleAutoSyncBtnText) {
      toggleAutoSyncBtnText.textContent = isAutoSyncActive ? '⏸ Pause Auto-Sync' : '▶ Resume Auto-Sync';
    }
  }

  async function triggerInboxSync(isAuto = false) {
    if (isSyncingInProgress) return;
    isSyncingInProgress = true;
    inboxRequestVersion++;
    updateAutoSyncUI();

    if (syncInboxBtn) syncInboxBtn.disabled = true;
    if (syncInboxBtnText) syncInboxBtnText.textContent = 'Syncing mailboxes…';

    try {
      const res = await fetch(`${API_BASE}/api/inbox/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxMessages: 150 })
      });
      const json = await res.json();
      if (res.ok && json.success && json.data) {
        currentInboxResponses = json.data;
        renderInboxView(json.data);
        const partial = mailboxSyncResult(json.data);
        inboxSyncMessage(partial);
        if (!isAuto) {
          showToast(partial || json.message, partial ? 'warning' : 'success');
        }
      } else {
        throw new Error(json.error || 'Failed to sync mailboxes.');
      }
    } catch (err) {
      console.warn('Error syncing inboxes:', err.message);
      inboxSyncMessage(err.message || 'Could not sync mailboxes.');
      if (!isAuto) showToast('Error syncing inboxes: ' + err.message, 'danger');
    } finally {
      autoSyncRemainingSeconds = 300;
      isSyncingInProgress = false;
      if (syncInboxBtn) syncInboxBtn.disabled = false;
      if (syncInboxBtnText) syncInboxBtnText.textContent = 'Sync mailboxes';
      updateAutoSyncUI();
    }
  }

  // Auto-Sync 1-Second Countdown Ticker
  setInterval(() => {
    if (isAutoSyncActive && !isSyncingInProgress) {
      autoSyncRemainingSeconds--;
      if (autoSyncRemainingSeconds <= 0) {
        triggerInboxSync(true);
      } else {
        updateAutoSyncUI();
      }
    }
  }, 1000);

  if (toggleAutoSyncBtn) {
    toggleAutoSyncBtn.addEventListener('click', () => {
      isAutoSyncActive = !isAutoSyncActive;
      if (isAutoSyncActive && autoSyncRemainingSeconds <= 0) {
        autoSyncRemainingSeconds = 300;
      }
      updateAutoSyncUI();
      showToast(`5-Minute Auto-Sync is now ${isAutoSyncActive ? 'ACTIVE (scans every 5 mins)' : 'PAUSED'}`, 'info');
    });
  }

  if (syncInboxBtn) {
    syncInboxBtn.addEventListener('click', () => {
      triggerInboxSync(false);
    });
  }

  async function loadInboxResponses() {
    if (isSyncingInProgress) return;
    const version = ++inboxRequestVersion;
    try {
      const res = await fetch(`${API_BASE}/api/inbox/responses`);
      const data = await res.json();
      if (version !== inboxRequestVersion) return;
      if (!res.ok || !data.stats || !Array.isArray(data.genuine) || !Array.isArray(data.automated)) {
        throw new Error('Could not load saved messages. Try syncing mailboxes.');
      }
      currentInboxResponses = data;
      renderInboxView(data);
      inboxSyncMessage(mailboxSyncResult(data));
    } catch (e) {
      if (version !== inboxRequestVersion) return;
      inboxSyncMessage(e.message || 'Could not load saved messages.');
      if (!currentInboxResponses.stats) renderResponseCards();
      console.warn('Failed to load inbox responses:', e.message);
    }
  }

  // =====================================================
  // 🚨 VIP COMPANY ALERT SYSTEM — Superset, Capgemini, etc.
  // =====================================================
  const VIP_COMPANIES = [
    'superset', 'capgemini', 'google', 'microsoft', 'amazon', 'meta', 'apple',
    'netflix', 'uber', 'stripe', 'atlassian', 'salesforce', 'adobe', 'oracle',
    'infosys', 'wipro', 'tcs', 'accenture', 'deloitte', 'mckinsey', 'ibm'
  ];

  // Track which VIP emails already alerted (persisted in localStorage)
  let vipAlertedIds = readStoredIds('vipAlertedIds');

  function saveVipAlerted() {
    rememberIds('vipAlertedIds', vipAlertedIds);
  }

  const vipDialog = document.getElementById('vipAlertDialog');
  const vipGmailLink = document.getElementById('vipAlertGmail');
  const vipQueue = new Map();
  let activeVipReply = null;
  const popupEpochs = new Map();
  const maxPopupAge = 24 * 60 * 60 * 1000;

  function popupCutoff(feed) {
    const storageKey = 'inboxPopupStart:' + feed;
    const now = Date.now();
    let firstSnapshot = popupEpochs.get(feed);
    if (!firstSnapshot) {
      try {
        firstSnapshot = Number(localStorage.getItem(storageKey));
      } catch {}
      if (!Number.isFinite(firstSnapshot) || firstSnapshot <= 0 || firstSnapshot > now) {
        popupEpochs.set(feed, now);
        try {
          localStorage.setItem(storageKey, String(now));
        } catch {}
        // Start from this snapshot without replaying the cached inbox.
        return null;
      }
      popupEpochs.set(feed, firstSnapshot);
    }
    return Math.max(firstSnapshot, now - maxPopupAge);
  }

  function recentPopupMail(reply, cutoff) {
    const value = Object.hasOwn(reply, 'messageDate') ? reply.messageDate : reply.date;
    const timestamp = typeof value === 'string' ? Date.parse(value) : NaN;
    return cutoff !== null && timestamp >= cutoff && timestamp <= Date.now();
  }

  function vipCompany(reply) {
    const fields = [reply.company, reply.from, reply.senderEmail, reply.subject].join(' ').toLowerCase();
    return VIP_COMPANIES.find(company => new RegExp('\\b' + company + '\\b').test(fields));
  }

  function receivedInbox(reply) {
    const account = typeof reply.recipientAccount === 'string' ? reply.recipientAccount.trim() : '';
    return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(account) ? account : '';
  }

  function vipGmailUrl(reply, account) {
    if (!account) return '';
    const id = String(reply.messageId || reply.id || '').trim().replace(/^<|>$/g, '');
    const messageId = /^[^\s<>@]+@[^\s<>@]+$/.test(id) ? id : '';
    const sender = String(reply.senderEmail || '').trim();
    const subject = String(reply.subject || '').replace(/["\r\n]/g, ' ').trim();
    const search = messageId ? 'rfc822msgid:' + messageId
      : [sender && 'from:' + sender, subject && 'subject:"' + subject + '"'].filter(Boolean).join(' ');
    if (!search) return '';
    const gmail = new URL('https://mail.google.com/mail/');
    gmail.searchParams.set('authuser', account);
    gmail.hash = 'search/' + encodeURIComponent(search);
    return gmail.href;
  }

  function showNextVipAlert() {
    if (vipDialog.open) return;
    const cutoff = Math.max(popupEpochs.get('vip'), Date.now() - maxPopupAge);
    for (const [key, { reply }] of vipQueue) {
      if (!recentPopupMail(reply, cutoff)) vipQueue.delete(key);
    }
    if (!vipQueue.size) return;
    const [key, { reply, company }] = vipQueue.entries().next().value;
    vipQueue.delete(key);
    activeVipReply = reply;
    vipAlertedIds.add(key);
    saveVipAlerted();

    const account = receivedInbox(reply);
    const accountLabel = account || 'Receiving inbox unavailable';
    const subject = reply.subject || '(No subject)';
    const sender = reply.senderEmail || reply.senderName || 'Sender unavailable';
    const snippet = String(reply.bodySnippet || reply.snippet || reply.bodyText || '').trim().slice(0, 240);
    document.getElementById('vipAlertCompany').textContent = company + ' inbox update';
    document.getElementById('vipAlertSubject').textContent = subject;
    document.getElementById('vipAlertAccount').textContent = accountLabel;
    document.getElementById('vipAlertSender').textContent = sender;
    const preview = document.getElementById('vipAlertSnippet');
    preview.hidden = !snippet;
    preview.textContent = snippet;
    const gmail = vipGmailUrl(reply, account);
    vipGmailLink.hidden = !gmail;
    if (gmail) vipGmailLink.href = gmail;
    else vipGmailLink.removeAttribute('href');
    vipDialog.showModal();

    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      for (let i = 0; i < 3; i++) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.frequency.value = 880;
        const start = ctx.currentTime + i * 0.35;
        gain.gain.setValueAtTime(0.4, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.3);
        osc.start(start);
        osc.stop(start + 0.3);
      }
      setTimeout(() => ctx.close().catch(() => {}), 1100);
    } catch {}

    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(company.toUpperCase() + ' inbox update', {
        body: `${subject}\nReceived in: ${accountLabel}\nFrom: ${sender}`
      });
    }
  }

  document.getElementById('vipAlertDismiss').addEventListener('click', () => vipDialog.close());
  vipDialog.addEventListener('close', () => {
    activeVipReply = null;
    showNextVipAlert();
  });
  document.getElementById('vipAlertInbox').addEventListener('click', () => {
    const reply = activeVipReply;
    if (!reply) return;
    vipDialog.close();
    currentActiveAccountFilter = receivedInbox(reply) || 'all';
    currentActiveInboxTab = 'genuine';
    switchToMode('inbox');
    openEmailInReaderPane(reply);
  });

  function checkVipAlerts(data) {
    const cutoff = popupCutoff('vip');
    if (cutoff === null) return;
    for (const reply of data.genuine || []) {
      if (!recentPopupMail(reply, cutoff)) continue;
      const company = vipCompany(reply);
      if (!company) continue;
      const legacyKey = reply.messageId || (reply.from + '_' + reply.subject);
      const key = (reply.id || legacyKey) + '@' + receivedInbox(reply);
      if (!vipAlertedIds.has(key) && !vipAlertedIds.has(legacyKey)) {
        vipQueue.set(key, { reply, company });
      }
    }
    showNextVipAlert();
  }

  // =====================================================
  // 🌟 TATA TRUST SPECIAL VIP WATCHER & POPUP ENGINE
  // =====================================================
  let tataAlertedIds = readStoredIds('tataAlertedIds');

  function saveTataAlerted() {
    rememberIds('tataAlertedIds', tataAlertedIds);
  }

  async function checkTataTrustStatus() {
    try {
      const res = await fetch(`${API_BASE}/api/tata-trust/status`);
      const data = await res.json();
      if (!res.ok || !Array.isArray(data.allReplies)) return;
      const cutoff = popupCutoff('tata');

      // Update nav badge
      const badge = document.getElementById('navTataTrustBadge');
      if (badge) {
        if (data.unreadCount > 0) {
          badge.textContent = String(data.unreadCount);
          badge.className = 'mode-tab-pill';
        } else {
          badge.textContent = `${(data.allReplies || []).length} Stored`;
          badge.className = 'mode-tab-pill nav-hidden-count';
        }
      }

      // Check if new unacknowledged reply exists
      if (data.hasNewReply && data.latestReply && recentPopupMail(data.latestReply, cutoff)) {
        const reply = data.latestReply;
        const uid = reply.id || (reply.senderEmail + '_' + reply.subject);
        if (!tataAlertedIds.has(uid)) {
          tataAlertedIds.add(uid);
          saveTataAlerted();
          showTataTrustPopup(reply, (data.allReplies || []).length);
        }
      }
    } catch (e) {}
  }

  function showTataTrustPopup(reply, totalCount = 1) {
    const modal = document.getElementById('tataTrustModal');
    if (!modal) return;

    // Populate fields
    const senderEl = document.getElementById('tataModalSender');
    const dateEl = document.getElementById('tataModalDate');
    const subjectEl = document.getElementById('tataModalSubject');
    const accountEl = document.getElementById('tataModalAccount');
    const snippetEl = document.getElementById('tataModalSnippet');
    const totalBadge = document.getElementById('tataModalTotalBadge');
    const openGmailBtn = document.getElementById('tataOpenGmailBtn');

    if (senderEl) senderEl.textContent = `${reply.senderName || 'Tata Trust'} <${reply.senderEmail || ''}>`;
    if (dateEl) dateEl.textContent = reply.date || new Date().toLocaleString();
    if (subjectEl) subjectEl.textContent = reply.subject || '(No Subject)';
    const account = receivedInbox(reply);
    if (accountEl) accountEl.textContent = account || 'Receiving inbox unavailable';
    if (snippetEl) snippetEl.textContent = reply.bodySnippet || reply.bodyText || 'No text snippet available.';
    if (totalBadge) totalBadge.textContent = `${totalCount} Stored Repl${totalCount === 1 ? 'y' : 'ies'}`;
    if (openGmailBtn) {
      const gmail = vipGmailUrl(reply, account);
      openGmailBtn.style.display = gmail ? 'inline-flex' : 'none';
      if (gmail) openGmailBtn.href = gmail;
      else openGmailBtn.removeAttribute('href');
    }

    // Play loud audio alert
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      [523.25, 659.25, 783.99, 1046.50].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.type = 'triangle';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.4, ctx.currentTime + i * 0.2);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.2 + 0.35);
        osc.start(ctx.currentTime + i * 0.2);
        osc.stop(ctx.currentTime + i * 0.2 + 0.35);
      });
    } catch (e) {}

    // Browser notification
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(`🚨 TATA TRUST SE REPLY AAYA!`, {
        body: `Subject: ${reply.subject}\nFrom: ${reply.senderName || 'Tata Trust'}\nReceived in: ${account || 'Receiving inbox unavailable'}`,
        icon: '/favicon.ico'
      });
    }

    modal.classList.remove('hidden');
  }

  // Event listeners for Tata Trust modal
  document.getElementById('closeTataTrustModalBtn')?.addEventListener('click', () => {
    document.getElementById('tataTrustModal')?.classList.add('hidden');
  });

  document.getElementById('tataAckBtn')?.addEventListener('click', async () => {
    try {
      await fetch(`${API_BASE}/api/tata-trust/ack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'all' })
      });
    } catch(e) {}
    document.getElementById('tataTrustModal')?.classList.add('hidden');
    checkTataTrustStatus();
  });

  document.getElementById('modeTataTrustBtn')?.addEventListener('click', async () => {
    try {
      const res = await fetch(`${API_BASE}/api/tata-trust/status`);
      const data = await res.json();
      if (!res.ok) throw new Error('Unable to load Tata Trust replies');
      if (data.latestReply) {
        showTataTrustPopup(data.latestReply, (data.allReplies || []).length);
      } else {
        showToast('No Tata Trust replies yet.', 'info');
      }
    } catch(e) {
      showToast('Could not load Tata Trust replies.', 'error');
    }
  });

  // Start polling Tata Trust status every 10 seconds
  setInterval(checkTataTrustStatus, 10000);
  setTimeout(checkTataTrustStatus, 2000);
  // =====================================================

  function renderInboxView(data) {
    if (!data || !data.stats) return;
    // 🚨 VIP Check on every sync
    checkVipAlerts(data);


    // 1. Update Counter Badges on Account Switcher Pills
    const accStats = (data.stats && data.stats.accounts) ? data.stats.accounts : {};
    const accKeys = [...new Set([...senderRows.filter(account => account.active).map(account => account.user), ...Object.keys(accStats)])];
    const activeAccountCount = accKeys.length;

    const pillCountAll = document.getElementById('pillCountAll');
    const totalAll = (data.genuine ? data.genuine.length : 0) + (data.automated ? data.automated.length : 0);
    if (pillCountAll) pillCountAll.textContent = totalAll;
    const allAccountsLabel = document.querySelector('#inboxAccountPills [data-account="all"] .pill-text');
    if (allAccountsLabel) allAccountsLabel.textContent = 'All mailboxes';

    const mailboxPills = document.getElementById('inboxAccountPills');
    mailboxPills.querySelectorAll('[data-account]:not([data-account="all"])').forEach(button => button.remove());
    for (const email of accKeys) {
      mailboxPills.append(mailboxButton(email, accStats[email]?.label || email.split('@')[0],
        accStats[email]?.totalCount || 0, currentActiveAccountFilter === email));
    }
    mailboxPills.querySelector('[data-account="all"]').classList.toggle('active', currentActiveAccountFilter === 'all');

    // 2. Filter displayed lists based on selected sender account
    let dispGenuine = data.genuine || [];
    let dispAutomated = data.automated || [];
    if (currentActiveAccountFilter !== 'all') {
      const filterLower = currentActiveAccountFilter.toLowerCase();
      dispGenuine = dispGenuine.filter(x => {
        const acc = (x.recipientAccount || '').toLowerCase();
        return acc === filterLower;
      });
      dispAutomated = dispAutomated.filter(x => {
        const acc = (x.recipientAccount || '').toLowerCase();
        return acc === filterLower;
      });
    }

    const gCount = dispGenuine.length;
    const aCount = dispAutomated.length;
    const allCount = gCount + aCount;
    const bCount = data.stats.bouncesCount || 0;

    // Update Counts & Badges
    if (statGenuineCount) statGenuineCount.textContent = gCount;
    if (statAutomatedCount) statAutomatedCount.textContent = aCount;
    if (statBouncesFiltered) statBouncesFiltered.textContent = bCount;
    if (countBadgeAll) countBadgeAll.textContent = allCount;
    if (countBadgeGenuine) countBadgeGenuine.textContent = gCount;
    if (countBadgeAutomated) countBadgeAutomated.textContent = aCount;

    if (navGenuineBadge) {
      const totalGenAll = data.stats.genuineCount || 0;
      navGenuineBadge.textContent = totalGenAll > 0 ? String(totalGenAll) : '';
      navGenuineBadge.hidden = totalGenAll === 0;
    }

    if (autoAlertTitle) {
      const totalGenAll = data.stats.genuineCount || 0;
      autoAlertTitle.textContent = totalGenAll > 0 ? `${totalGenAll} recruiter replies` : 'No recruiter replies yet';
    }
    if (autoAlertSub) {
      if (data.genuine && data.genuine.length > 0) {
        const topCompanies = Array.from(new Set(data.genuine.map(g => g.company).filter(Boolean))).slice(0, 4);
        autoAlertSub.textContent = `Active replies received from ${topCompanies.join(', ')} & more across ${activeAccountCount} inboxes.`;
      } else {
        autoAlertSub.textContent = 'Check Inbox Radar for synced messages.';
      }
    }

    if (inboxLastSyncedLabel) {
      if (data.lastSyncedAt) {
        inboxLastSyncedLabel.textContent = `Last Synced: ${new Date(data.lastSyncedAt).toLocaleTimeString()}`;
      } else {
        inboxLastSyncedLabel.textContent = 'Last Synced: Not yet synced';
      }
    }

    renderResponseCards();
  }

  function getSenderInitials(company, senderName) {
    const raw = (company || senderName || 'HR').trim();
    const clean = raw.replace(/[^\w\s]/g, '').trim();
    const words = clean.split(/\s+/).filter(Boolean);
    if (words.length >= 2) {
      return (words[0][0] + words[1][0]).toUpperCase();
    }
    return (clean.slice(0, 2) || 'HR').toUpperCase();
  }

  function getSenderAvatarColor(str) {
    const colors = [
      'avatar-blue',
      'avatar-indigo',
      'avatar-purple',
      'avatar-emerald',
      'avatar-amber',
      'avatar-rose',
      'avatar-cyan'
    ];
    let hash = 0;
    for (let i = 0; i < (str || '').length; i++) {
      hash = str.charCodeAt(i) + ((hash << 5) - hash);
    }
    return colors[Math.abs(hash) % colors.length];
  }

  function renderResponseCards() {
    const query = (inboxSearchInput ? inboxSearchInput.value : '').toLowerCase().trim();

    // Ensure single full-width list is visible
    if (singleListViewContainer) singleListViewContainer.classList.remove('hidden');

    // Update tab navigation active classes
    if (tabNavAll) tabNavAll.classList.toggle('active', currentActiveInboxTab === 'all');
    if (tabNavGenuine) tabNavGenuine.classList.toggle('active', currentActiveInboxTab === 'genuine');
    if (tabNavAutomated) tabNavAutomated.classList.toggle('active', currentActiveInboxTab === 'automated');
    if (cardFilterGenuine) cardFilterGenuine.classList.toggle('active-metric', currentActiveInboxTab === 'genuine');
    if (cardFilterAutomated) cardFilterAutomated.classList.toggle('active-metric', currentActiveInboxTab === 'automated');

    // 1. Prepare items
    const rawGenuine = (currentInboxResponses.genuine || []).map(x => ({ ...x, isGenuine: true }));
    const rawAutomated = (currentInboxResponses.automated || []).map(x => ({ ...x, isGenuine: false }));

    const filterAccount = (item) => {
      if (currentActiveAccountFilter === 'all') return true;
      const acc = (item.recipientAccount || '').toLowerCase();
      const target = currentActiveAccountFilter.toLowerCase();
      return acc === target;
    };

    const filterSearch = (item) => {
      if (!query) return true;
      const text = `${item.company || ''} ${item.senderName || ''} ${item.senderEmail || ''} ${item.subject || ''} ${item.bodySnippet || ''} ${item.recipientAccount || ''}`.toLowerCase();
      return text.includes(query);
    };

    let items = [];
    if (currentActiveInboxTab === 'genuine') {
      items = rawGenuine.filter(filterAccount).filter(filterSearch);
    } else if (currentActiveInboxTab === 'automated') {
      items = rawAutomated.filter(filterAccount).filter(filterSearch);
    } else {
      // 'all': merge genuine and automated, sort by date descending
      const combined = [...rawGenuine, ...rawAutomated].filter(filterAccount).filter(filterSearch);
      combined.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
      items = combined;
    }

    // Update list summary text
    if (inboxListSummary) {
      const activeAccountCount = Object.keys(currentInboxResponses.stats?.accounts || {}).length;
      const accText = currentActiveAccountFilter === 'all' ? `across ${activeAccountCount} inboxes` : `for ${currentActiveAccountFilter}`;
      const count = Math.min(inboxVisibleLimit, items.length);
      inboxListSummary.textContent = `${count === items.length ? count : count + ' of ' + items.length} message${items.length === 1 ? '' : 's'} ${accText}`;
    }

    if (!responsesList) return;
    inboxLoadMore.hidden = items.length <= inboxVisibleLimit;

    if (items.length === 0) {
      let emptyMsg = currentInboxResponses.stats ? 'No messages match these filters.' : 'Saved messages could not be loaded.';
      let switchBtn = '';
      if (currentActiveInboxTab === 'genuine') {
        const autoCount = rawAutomated.filter(filterAccount).length;
        if (autoCount > 0) {
          emptyMsg = `0 Genuine interview inquiries yet for <strong>${escapeHtml(currentActiveAccountFilter)}</strong>, but <strong>${autoCount} Auto-Replies</strong> received.`;
          switchBtn = `<button type="button" class="btn-tiny btn-accent btn-switch-auto" style="margin-top: 10px; cursor: pointer;">🤖 View ${autoCount} Auto-Replies ➔</button>`;
        }
      }
      if (query || currentActiveAccountFilter !== 'all') {
        switchBtn += `<button type="button" class="btn-tiny btn-subtle btn-reset-filters" style="margin-top: 10px; margin-left: 8px; cursor: pointer;">✕ Reset All Filters</button>`;
      }
      responsesList.innerHTML = `
        <div class="inbox-empty-state">
          <div class="empty-icon">📬</div>
          <p class="empty-text">${emptyMsg}</p>
          <div class="empty-actions">${switchBtn}</div>
        </div>
      `;
      const btn = responsesList.querySelector('.btn-switch-auto');
      if (btn) btn.addEventListener('click', () => switchInboxTab('automated'));
      const resetBtn = responsesList.querySelector('.btn-reset-filters');
      if (resetBtn) {
        resetBtn.addEventListener('click', () => {
          if (inboxSearchInput) {
            inboxSearchInput.value = '';
            if (inboxSearchClearBtn) inboxSearchClearBtn.style.display = 'none';
          }
          currentActiveAccountFilter = 'all';
          switchInboxTab('all');
        });
      }
      return;
    }

    // Render modern high-density response cards
    responsesList.innerHTML = items.slice(0, inboxVisibleLimit).map(item => {
      const isGen = item.isGenuine;
      const isSelected = activeExpandedCardId === inboxItemKey(item);
      let cardCls = isGen ? 'genuine-card' : 'automated-card';
      if (isSelected) cardCls += ' selected-reading-card';

      let tagClass = isGen ? (item.tagType === 'warning' ? 'warning' : 'success') : 'info';
      const cleanTag = (item.classification || item.tag || (isGen ? 'Recruiter inquiry' : 'Auto-reply'))
        .replace(/^[\s\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]+/gu, '')
        .trim();
      const isUrgent = item.actionPriority && (item.actionPriority.includes('HIGH') || item.actionPriority.toLowerCase().includes('high'));

      const initials = getSenderInitials(item.company, item.senderName);
      const colorCls = getSenderAvatarColor(item.company || item.senderName || 'HR');

      return `
        <div class="response-card ${cardCls}" role="button" tabindex="0" aria-pressed="${isSelected}" data-id="${escapeHtml(inboxItemKey(item))}">
          <div class="response-card-main-row">
            <div class="response-avatar ${colorCls}">${escapeHtml(initials)}</div>
            <div class="response-card-content">
              <div class="response-card-header-line">
                <span class="response-card-company">${escapeHtml(item.company || 'Hiring Team')}</span>
                <span class="response-card-date">${escapeHtml(item.dateFormatted || item.date)}</span>
              </div>
              <div class="response-card-sender-line">${escapeHtml(item.senderName || 'Recruiter')} &lt;${escapeHtml(item.senderEmail || '')}&gt;</div>
              <div class="response-card-subject">${escapeHtml(item.subject || 'Application')}</div>
              <div class="response-card-snippet">${escapeHtml(item.bodySnippet || '')}</div>
              <div class="response-card-badges-row">
                ${getAccountBadgeHtml(item.recipientAccount)}
                <span class="badge-tag-pill ${tagClass}">${escapeHtml(cleanTag)}</span>
                ${isUrgent ? '<span class="badge-priority-pill">Urgent</span>' : ''}
              </div>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  // Live Large Scrollable Reader Pane Controller
  function openEmailInReaderPane(item) {
    if (!item) return;
    currentOpenItem = item;
    activeExpandedCardId = inboxItemKey(item);

    const readerPlaceholder = document.getElementById('inboxReaderPlaceholder');
    if (readerPlaceholder) readerPlaceholder.classList.add('hidden');

    if (inboxActiveReaderPane) {
      if (readerAccountBadge) {
        readerAccountBadge.innerHTML = getAccountBadgeHtml(item.recipientAccount);
      }
      if (readerCategoryPill) {
        const isGen = item.category === 'genuine' || item.isGenuine;
        readerCategoryPill.textContent = isGen ? 'Genuine inquiry' : 'Automated reply';
        readerCategoryPill.className = `reader-category-pill ${isGen ? 'pill-gen' : 'pill-auto'}`;
      }
      if (readerPriorityPill) {
        if (item.actionPriority && (item.actionPriority.includes('HIGH') || item.actionPriority.toLowerCase().includes('high'))) {
          readerPriorityPill.classList.remove('hidden');
          readerPriorityPill.textContent = 'Urgent';
        } else {
          readerPriorityPill.classList.add('hidden');
        }
      }

      const readerClassificationTag = document.getElementById('readerClassificationTag');
      if (readerClassificationTag) {
        const cleanTag = (item.classification || item.tag || 'Recruiter response')
          .replace(/^[\s\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]+/gu, '')
          .trim();
        readerClassificationTag.textContent = cleanTag;
        readerClassificationTag.className = `badge-tag-pill ${item.tagType || 'info'}`;
      }

      const readerRecipient = document.getElementById('readerRecipient');
      if (readerRecipient) {
        readerRecipient.textContent = `Received in: ${receivedInbox(item) || 'Inbox unavailable'}`;
      }

      if (readerDate) readerDate.textContent = item.dateFormatted || item.date;
      if (readerCompany) readerCompany.textContent = item.company || 'Hiring Team';
      if (readerSender) readerSender.textContent = `• ${item.senderName || 'Recruiter'} <${item.senderEmail || ''}>`;
      if (readerSubject) readerSubject.textContent = item.subject || 'Application';

      // Full message body text
      const fullText = item.bodyText || item.bodySnippet || 'No message content available.';
      if (readerBodyText) readerBodyText.textContent = fullText;

      // Sanitized HTML alternative
      const readerBodyHtml = document.getElementById('readerBodyHtml');
      const readerFormatToggleBar = document.getElementById('readerFormatToggleBar');
      const readerShowTextBtn = document.getElementById('readerShowTextBtn');
      const readerShowHtmlBtn = document.getElementById('readerShowHtmlBtn');

      if (item.bodyHtml && item.bodyHtml.trim()) {
        if (readerBodyHtml) readerBodyHtml.innerHTML = item.bodyHtml;
        if (readerFormatToggleBar) readerFormatToggleBar.classList.remove('hidden');
      } else {
        if (readerFormatToggleBar) readerFormatToggleBar.classList.add('hidden');
        if (readerBodyHtml) readerBodyHtml.innerHTML = '';
      }

      // Default to plain text
      if (readerBodyText) readerBodyText.classList.remove('hidden');
      if (readerBodyHtml) readerBodyHtml.classList.add('hidden');
      if (readerShowTextBtn) readerShowTextBtn.classList.add('active');
      if (readerShowHtmlBtn) readerShowHtmlBtn.classList.remove('active');

      // Attachments
      const readerAttachmentsBox = document.getElementById('readerAttachmentsBox');
      const readerAttCount = document.getElementById('readerAttCount');
      const readerAttList = document.getElementById('readerAttList');

      if (item.attachments && item.attachments.length > 0) {
        if (readerAttachmentsBox) readerAttachmentsBox.classList.remove('hidden');
        if (readerAttCount) readerAttCount.textContent = item.attachments.length;
        if (readerAttList) {
          readerAttList.innerHTML = item.attachments.map(att => `
            <span class="reader-att-pill">
              <span>📎 ${escapeHtml(att.filename)}</span>
              <span class="reader-att-size">(${escapeHtml(att.sizeFormatted || 'File')})</span>
            </span>
          `).join('');
        }
      } else {
        if (readerAttachmentsBox) readerAttachmentsBox.classList.add('hidden');
      }

      // Quoted Conversation Thread
      const readerQuotedBox = document.getElementById('readerQuotedBox');
      const readerQuotedContent = document.getElementById('readerQuotedContent');
      const readerQuotedArrow = document.getElementById('readerQuotedArrow');

      if (item.quotedThread && item.quotedThread.trim()) {
        if (readerQuotedBox) readerQuotedBox.classList.remove('hidden');
        if (readerQuotedContent) {
          readerQuotedContent.textContent = item.quotedThread;
          readerQuotedContent.classList.add('hidden');
        }
        if (readerQuotedArrow) readerQuotedArrow.textContent = '▾';
      } else {
        if (readerQuotedBox) readerQuotedBox.classList.add('hidden');
      }

      if (readerReplyGmailBtn) {
        const gmail = vipGmailUrl(item, receivedInbox(item));
        readerReplyGmailBtn.hidden = !gmail;
        if (gmail) readerReplyGmailBtn.href = gmail;
        else readerReplyGmailBtn.removeAttribute('href');
      }

      inboxActiveReaderPane.classList.remove('hidden');
      inboxView.classList.add('inbox-reading');
      if (readerBodyContainer) readerBodyContainer.scrollTop = 0;
    }

    renderResponseCards();
  }

  function closeReaderPane() {
    const previousId = activeExpandedCardId;
    if (inboxActiveReaderPane) inboxActiveReaderPane.classList.add('hidden');
    const readerPlaceholder = document.getElementById('inboxReaderPlaceholder');
    if (readerPlaceholder) readerPlaceholder.classList.remove('hidden');
    activeExpandedCardId = null;
    currentOpenItem = null;
    inboxView.classList.remove('inbox-reading');
    renderResponseCards();
    [...responsesList.querySelectorAll('.response-card')].find(card => card.dataset.id === previousId)?.focus();
  }

  if (closeReaderPaneBtn) closeReaderPaneBtn.addEventListener('click', closeReaderPane);
  if (readerCloseBottomBtn) readerCloseBottomBtn.addEventListener('click', closeReaderPane);

  const mobileReaderBackBtn = document.getElementById('mobileReaderBackBtn');
  if (mobileReaderBackBtn) mobileReaderBackBtn.addEventListener('click', closeReaderPane);

  if (readerCopyEmailBtn) {
    readerCopyEmailBtn.addEventListener('click', () => {
      if (currentOpenItem && currentOpenItem.senderEmail) {
        navigator.clipboard.writeText(currentOpenItem.senderEmail).then(() => {
          showToast(`Copied ${currentOpenItem.senderEmail} to clipboard!`, 'success');
        });
      }
    });
  }

  if (readerCopySubjectBtn) {
    readerCopySubjectBtn.addEventListener('click', () => {
      if (currentOpenItem && currentOpenItem.subject) {
        navigator.clipboard.writeText(currentOpenItem.subject).then(() => {
          showToast(`Copied subject to clipboard!`, 'success');
        });
      }
    });
  }

  // Format Switcher Buttons (Plain Text vs Formatted HTML)
  const readerShowTextBtn = document.getElementById('readerShowTextBtn');
  const readerShowHtmlBtn = document.getElementById('readerShowHtmlBtn');

  if (readerShowTextBtn) {
    readerShowTextBtn.addEventListener('click', () => {
      readerShowTextBtn.classList.add('active');
      if (readerShowHtmlBtn) readerShowHtmlBtn.classList.remove('active');
      if (readerBodyText) readerBodyText.classList.remove('hidden');
      if (readerBodyHtml) readerBodyHtml.classList.add('hidden');
    });
  }

  if (readerShowHtmlBtn) {
    readerShowHtmlBtn.addEventListener('click', () => {
      readerShowHtmlBtn.classList.add('active');
      if (readerShowTextBtn) readerShowTextBtn.classList.remove('active');
      if (readerBodyText) readerBodyText.classList.add('hidden');
      if (readerBodyHtml) readerBodyHtml.classList.remove('hidden');
    });
  }

  // Quoted Thread Toggle Listener
  const readerQuotedToggle = document.getElementById('readerQuotedToggle');
  const readerQuotedContent = document.getElementById('readerQuotedContent');
  const readerQuotedArrow = document.getElementById('readerQuotedArrow');
  if (readerQuotedToggle) {
    readerQuotedToggle.addEventListener('click', () => {
      if (readerQuotedContent) {
        const isCollapsed = readerQuotedContent.classList.contains('hidden');
        readerQuotedContent.classList.toggle('hidden', !isCollapsed);
        if (readerQuotedArrow) readerQuotedArrow.textContent = isCollapsed ? '▴' : '▾';
      }
    });
  }

  // Filter Switcher
  function switchInboxTab(tab) {
    currentActiveInboxTab = tab;
    inboxVisibleLimit = inboxPageSize;
    renderInboxView(currentInboxResponses);
  }

  if (tabNavAll) tabNavAll.addEventListener('click', () => switchInboxTab('all'));
  if (tabNavGenuine) tabNavGenuine.addEventListener('click', () => switchInboxTab('genuine'));
  if (tabNavAutomated) tabNavAutomated.addEventListener('click', () => switchInboxTab('automated'));
  if (cardFilterGenuine) cardFilterGenuine.addEventListener('click', () => switchInboxTab('genuine'));
  if (cardFilterAutomated) cardFilterAutomated.addEventListener('click', () => switchInboxTab('automated'));

  function mailboxButton(email, label, count, selected) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'account-pill-btn';
    button.dataset.account = email;
    button.title = email;
    button.classList.toggle('active', selected);
    const name = document.createElement('span');
    name.className = 'pill-text';
    name.textContent = label;
    const counter = document.createElement('span');
    counter.className = 'pill-counter';
    counter.textContent = count;
    button.append(name, counter);
    return button;
  }

  document.getElementById('inboxAccountPills').addEventListener('click', event => {
    const button = event.target.closest('.account-pill-btn');
    if (!button) return;
    currentActiveAccountFilter = button.dataset.account || 'all';
    inboxVisibleLimit = inboxPageSize;
    renderInboxView(currentInboxResponses);
  });

  const inboxSearchClearBtn = document.getElementById('inboxSearchClearBtn');
  inboxLoadMore.addEventListener('click', () => {
    inboxVisibleLimit += inboxPageSize;
    renderResponseCards();
  });
  if (inboxSearchInput) {
    inboxSearchInput.addEventListener('input', () => {
      if (inboxSearchClearBtn) {
        inboxSearchClearBtn.style.display = inboxSearchInput.value ? 'block' : 'none';
      }
      inboxVisibleLimit = inboxPageSize;
      renderResponseCards();
    });
  }

  if (inboxSearchClearBtn) {
    inboxSearchClearBtn.addEventListener('click', () => {
      if (inboxSearchInput) {
        inboxSearchInput.value = '';
        inboxSearchClearBtn.style.display = 'none';
        inboxSearchInput.focus();
      }
      inboxVisibleLimit = inboxPageSize;
      renderResponseCards();
    });
  }

  function selectInboxCard(event) {
    const card = event.target.closest('.response-card');
    if (!card) return;
    const allItems = [...(currentInboxResponses.genuine || []), ...(currentInboxResponses.automated || [])];
    const item = allItems.find(row => inboxItemKey(row) === card.dataset.id);
    if (!item) return;
    openEmailInReaderPane(item);
    (window.matchMedia('(max-width: 900px)').matches ? mobileReaderBackBtn : closeReaderPaneBtn)?.focus();
  }

  responsesList.addEventListener('click', selectInboxCard);
  responsesList.addEventListener('keydown', event => {
    if (!['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    selectInboxCard(event);
  });

  function openInboxDetailModal(item) {
    if (!inboxDetailModal) return;

    activeModalEmail = item.senderEmail || '';

    const modalAccountPill = document.getElementById('modalAccountPill');
    if (modalAccountPill) {
      modalAccountPill.innerHTML = getAccountBadgeHtml(item.recipientAccount);
    }

    if (modalTagPill) {
      modalTagPill.textContent = item.tag;
      modalTagPill.className = `badge-tag-pill ${item.tagType || 'accent'}`;
    }
    if (modalPriorityPill) {
      if (item.actionPriority && item.actionPriority.includes('HIGH')) {
        modalPriorityPill.classList.remove('hidden');
        modalPriorityPill.textContent = item.actionPriority;
      } else {
        modalPriorityPill.classList.add('hidden');
      }
    }
    if (modalSubject) modalSubject.textContent = item.subject;
    if (modalCompany) modalCompany.textContent = item.company || 'Company';
    if (modalSender) modalSender.textContent = `${item.senderName} <${item.senderEmail}>`;
    if (modalDate) modalDate.textContent = item.dateFormatted || item.date;
    if (modalMessageContent) modalMessageContent.textContent = item.bodySnippet || 'No text content available.';
    if (modalOpenGmailBtn) modalOpenGmailBtn.href = item.gmailSearchUrl || '#';

    inboxDetailModal.classList.remove('hidden');
  }

  if (closeInboxModalBtn) {
    closeInboxModalBtn.addEventListener('click', () => {
      if (inboxDetailModal) inboxDetailModal.classList.add('hidden');
    });
  }

  if (modalCopyEmailBtn) {
    modalCopyEmailBtn.addEventListener('click', () => {
      if (activeModalEmail) {
        navigator.clipboard.writeText(activeModalEmail).then(() => {
          showToast(`Copied ${activeModalEmail} to clipboard!`, 'success');
        });
      }
    });
  }

  if (inboxDetailModal) {
    inboxDetailModal.addEventListener('click', (e) => {
      if (e.target === inboxDetailModal) {
        inboxDetailModal.classList.add('hidden');
      }
    });
  }

  // =============================================================
  // 🧹 GMAIL INBOX BOUNCE & GHOST PURGE CONTROLLER
  // =============================================================
  let activeBounceAccount = '';
  let currentBounceData = null;
  let activeBounceTab = 'clear'; // 'clear' | 'doubt' | 'history'
  let currentSnippetItem = null;

  // DOM Elements
  const bouncesAccountPills = document.getElementById('bouncesAccountPills');
  const rescanBouncesBtn = document.getElementById('rescanBouncesBtn');
  const rescanBouncesBtnText = document.getElementById('rescanBouncesBtnText');
  const sweepSentBouncesBtn = document.getElementById('sweepSentBouncesBtn');
  const sweepSentBtnText = document.getElementById('sweepSentBtnText');
  const openPurgeModalBtn = document.getElementById('openPurgeModalBtn');
  const purgeAllBtnText = document.getElementById('purgeAllBtnText');
  const ghostSweeperTimer = document.getElementById('ghostSweeperTimer');
  let ghostAutoSweeperRemainingSec = 30;
  let isGhostAutoSweeping = false;

  const bouncesIndicationBox = document.getElementById('bouncesIndicationBox');
  const bouncesIndicationIcon = document.getElementById('bouncesIndicationIcon');
  const bouncesIndicationTitle = document.getElementById('bouncesIndicationTitle');
  const bouncesIndicationText = document.getElementById('bouncesIndicationText');
  const bouncesIndicationBadge = document.getElementById('bouncesIndicationBadge');

  const statBouncesClearCount = document.getElementById('statBouncesClearCount');
  const statBouncesDoubtCount = document.getElementById('statBouncesDoubtCount');
  const statBouncesProtectedCount = document.getElementById('statBouncesProtectedCount');
  const statBouncesTotalPurged = document.getElementById('statBouncesTotalPurged');
  const navBounceCountBadge = document.getElementById('navBounceCountBadge');

  const tabBounceClear = document.getElementById('tabBounceClear');
  const tabBounceDoubt = document.getElementById('tabBounceDoubt');
  const tabBounceHistory = document.getElementById('tabBounceHistory');
  const tabCountClear = document.getElementById('tabCountClear');
  const tabCountDoubt = document.getElementById('tabCountDoubt');
  const tabCountHistory = document.getElementById('tabCountHistory');
  const bouncesSearchInput = document.getElementById('bouncesSearchInput');

  const bouncesClearList = document.getElementById('bouncesClearList');
  const bouncesDoubtList = document.getElementById('bouncesDoubtList');
  const bouncesHistoryList = document.getElementById('bouncesHistoryList');

  // Modals
  const bouncePurgeModal = document.getElementById('bouncePurgeModal');
  const closeBouncePurgeModalBtn = document.getElementById('closeBouncePurgeModalBtn');
  const cancelBouncePurgeBtn = document.getElementById('cancelBouncePurgeBtn');
  const confirmBouncePurgeBtn = document.getElementById('confirmBouncePurgeBtn');
  const confirmBouncePurgeBtnText = document.getElementById('confirmBouncePurgeBtnText');
  const purgeModalIndicationTitle = document.getElementById('purgeModalIndicationTitle');
  const purgeModalIndicationSub = document.getElementById('purgeModalIndicationSub');
  const purgeTrashFolderLabel = document.getElementById('purgeTrashFolderLabel');
  const purgeProgressBox = document.getElementById('purgeProgressBox');
  const purgeProgressBarFill = document.getElementById('purgeProgressBarFill');
  const purgeProgressText = document.getElementById('purgeProgressText');
  const purgeProgressPercent = document.getElementById('purgeProgressPercent');

  const bounceSnippetModal = document.getElementById('bounceSnippetModal');
  const closeBounceSnippetModalBtn = document.getElementById('closeBounceSnippetModalBtn');
  const dismissSnippetModalBtn = document.getElementById('dismissSnippetModalBtn');
  const deleteFromSnippetModalBtn = document.getElementById('deleteFromSnippetModalBtn');
  const snippetModalRecipient = document.getElementById('snippetModalRecipient');
  const snippetModalReason = document.getElementById('snippetModalReason');
  const snippetModalDate = document.getElementById('snippetModalDate');
  const snippetModalBodyText = document.getElementById('snippetModalBodyText');

  // Link Recruiter Radar Bounce card directly to this cleaner deck
  const statBouncesCard = document.getElementById('statBouncesFiltered')?.closest('.inbox-metric-card');
  if (statBouncesCard) {
    statBouncesCard.classList.remove('metric-disabled');
    statBouncesCard.style.cursor = 'pointer';
    statBouncesCard.title = 'Click to open Ghost & Bounce Purge Deck';
    statBouncesCard.addEventListener('click', () => switchToMode('bounces'));
  }

  function renderBounceMailboxes(accounts) {
    const active = accounts.filter(account => account.active);
    if (!active.some(account => account.user === activeBounceAccount)) activeBounceAccount = active[0]?.user || '';
    const signature = active.map(account => account.user).join(',');
    if (bouncesAccountPills.dataset.accounts === signature) return;
    bouncesAccountPills.dataset.accounts = signature;
    bouncesAccountPills.replaceChildren(...active.map(account => mailboxButton(
      account.user, account.label, 0, activeBounceAccount === account.user
    )));
  }

  bouncesAccountPills.addEventListener('click', event => {
    const button = event.target.closest('.account-pill-btn');
    if (!button) return;
    bouncesAccountPills.querySelectorAll('.account-pill-btn').forEach(item => item.classList.toggle('active', item === button));
    activeBounceAccount = button.dataset.account;
    loadBounceScanner(activeBounceAccount);
  });

  const clearAuditHistoryBtn = document.getElementById('clearAuditHistoryBtn');
  const emptyTrashBtn = document.getElementById('emptyTrashBtn');

  // Tabs navigation
  function switchBounceTab(tab) {
    activeBounceTab = tab;
    [tabBounceClear, tabBounceDoubt, tabBounceHistory].forEach(t => t && t.classList.remove('active'));
    [bouncesClearList, bouncesDoubtList, bouncesHistoryList].forEach(l => l && l.classList.add('hidden'));

    if (clearAuditHistoryBtn) clearAuditHistoryBtn.classList.toggle('hidden', tab !== 'history');
    if (emptyTrashBtn) emptyTrashBtn.classList.toggle('hidden', tab !== 'history');

    if (tab === 'clear') {
      if (tabBounceClear) tabBounceClear.classList.add('active');
      if (bouncesClearList) bouncesClearList.classList.remove('hidden');
    } else if (tab === 'doubt') {
      if (tabBounceDoubt) tabBounceDoubt.classList.add('active');
      if (bouncesDoubtList) bouncesDoubtList.classList.remove('hidden');
    } else if (tab === 'history') {
      if (tabBounceHistory) tabBounceHistory.classList.add('active');
      if (bouncesHistoryList) bouncesHistoryList.classList.remove('hidden');
      loadBounceHistory();
    }
  }

  if (tabBounceClear) tabBounceClear.addEventListener('click', () => switchBounceTab('clear'));
  if (tabBounceDoubt) tabBounceDoubt.addEventListener('click', () => switchBounceTab('doubt'));
  if (tabBounceHistory) tabBounceHistory.addEventListener('click', () => switchBounceTab('history'));

  if (clearAuditHistoryBtn) {
    clearAuditHistoryBtn.addEventListener('click', async () => {
      try {
        clearAuditHistoryBtn.disabled = true;
        clearAuditHistoryBtn.textContent = '⏳ Clearing...';
        const res = await fetch('/api/bounces/history', { method: 'DELETE' });
        const data = await res.json();
        if (data.success) {
          showToast('Audit history log cleared successfully.', 'success');
          loadBounceHistory();
        } else {
          showToast(data.error || 'Failed to clear history', 'danger');
        }
      } catch (e) {
        showToast('Error: ' + e.message, 'danger');
      } finally {
        clearAuditHistoryBtn.disabled = false;
        clearAuditHistoryBtn.textContent = '🗑️ Clear History Log';
      }
    });
  }

  if (emptyTrashBtn) {
    emptyTrashBtn.addEventListener('click', async () => {
      if (!confirm('Are you sure you want to permanently empty the Gmail Trash folder? This will delete all messages currently inside Trash/Bin forever.')) return;
      try {
        emptyTrashBtn.disabled = true;
        emptyTrashBtn.textContent = '⏳ Emptying Trash...';
        const res = await fetch('/api/bounces/empty-trash', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ account: activeBounceAccount })
        });
        const data = await res.json();
        if (data.success) {
          showToast('Gmail Trash permanently emptied!', 'success');
          loadBounceScanner(activeBounceAccount);
        } else {
          showToast(data.error || 'Failed to empty trash', 'danger');
        }
      } catch (e) {
        showToast('Error: ' + e.message, 'danger');
      } finally {
        emptyTrashBtn.disabled = false;
        emptyTrashBtn.textContent = '🔥 Empty Gmail Trash';
      }
    });
  }

  // Sweep and clean failed sent mails from Sent Mail folder on demand
  if (sweepSentBouncesBtn) {
    sweepSentBouncesBtn.addEventListener('click', async () => {
      if (!confirm(`Bro, sweep all historical failed/bounced sent emails from Gmail Sent Mail for ${activeBounceAccount}?\n\nThis will remove orphaned threads and 'reply was deleted' messages from your Gmail. All failed records remain safely stored in your local database so our bot will never email them again.`)) {
        return;
      }
      sweepSentBouncesBtn.disabled = true;
      if (sweepSentBtnText) sweepSentBtnText.textContent = '⏳ Sweeping Sent Mail...';
      if (bouncesIndicationTitle) bouncesIndicationTitle.textContent = `Bro, sweeping Sent Mail in ${activeBounceAccount}...`;
      if (bouncesIndicationText) bouncesIndicationText.textContent = 'Searching for sent emails to historical bounced recipients...';
      if (bouncesIndicationBadge) {
        bouncesIndicationBadge.textContent = 'CLEANING SENT';
        bouncesIndicationBadge.className = 'callout-badge fill-danger';
      }

      try {
        const res = await fetch('/api/bounces/purge-sent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            account: activeBounceAccount,
            sweepAllHistorical: true
          })
        });
        const data = await res.json();
        if (!data.success && data.error) throw new Error(data.error);

        showToast(`🎉 Bro, moved ${data.purgedSentCount || 0} failed sent email(s) from Sent Mail to Trash in ${activeBounceAccount}!`, 'success');
        loadBounceHistory();
        loadBounceScanner(activeBounceAccount);
      } catch (err) {
        showToast(`Sent sweep failed: ${err.message}`, 'error');
      } finally {
        sweepSentBouncesBtn.disabled = false;
        if (sweepSentBtnText) sweepSentBtnText.textContent = '🧹 Clean Sent Mail';
      }
    });
  }

  // -------------------------------------------------------------
  // 5-MINUTE AUTONOMOUS SWEEPER TICKER & BACKGROUND EXECUTOR
  // (Zero manual clicks needed: cleans Inbox & Sent Mail automatically!)
  // -------------------------------------------------------------
  function updateGhostSweeperTimerUI() {
    if (!ghostSweeperTimer) return;
    const m = Math.floor(ghostAutoSweeperRemainingSec / 60);
    const s = ghostAutoSweeperRemainingSec % 60;
    ghostSweeperTimer.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  async function syncGhostSweeperStatus() {
    try {
      const res = await fetch('/api/bounces/auto-status');
      const data = await res.json();
      if (data && typeof data.remainingSeconds === 'number') {
        ghostAutoSweeperRemainingSec = data.remainingSeconds;
        updateGhostSweeperTimerUI();
      }
    } catch (e) {}
  }

  // 1-Second Countdown Ticker: Automatically fires every 30 seconds
  setInterval(async () => {
    ghostAutoSweeperRemainingSec--;
    if (ghostAutoSweeperRemainingSec <= 0) {
      ghostAutoSweeperRemainingSec = 30; // Reset 30-sec countdown
      updateGhostSweeperTimerUI();

      // Trigger multi-inbox background auto-sweep across all accounts without requiring user interaction
      if (!isGhostAutoSweeping) {
        isGhostAutoSweeping = true;
        try {
          const res = await fetch('/api/bounces/auto-sweep', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sweepHistorical: true })
          });
          const sweepData = await res.json();
          if (sweepData && sweepData.totalPurged > 0) {
            showToast(`🧹 [30-Sec Ghost Cleaner] Automatically cleaned ${sweepData.totalInboxPurged || 0} bounce notice(s) and ${sweepData.totalSentPurged || 0} sent email(s) across inboxes to Trash!`, 'success');
          }
        } catch (e) {
          console.warn('Ghost auto-sweep error:', e.message);
        } finally {
          isGhostAutoSweeping = false;
          loadBounceScanner(activeBounceAccount, { silent: true });
          loadBounceHistory();
        }
      }
    } else {
      updateGhostSweeperTimerUI();
    }
  }, 1000);

  // Sync with backend timer every 10s
  setInterval(syncGhostSweeperStatus, 10000);
  syncGhostSweeperStatus();

  // Auto-refresh bounce counts silently every 30s so user never sees stale numbers
  setInterval(() => {
    if (activeBounceAccount) {
      loadBounceScanner(activeBounceAccount, { silent: true });
    }
  }, 30000);

  // Scan bounces function
  async function loadBounceScanner(account = activeBounceAccount, { silent = false } = {}) {
    if (!silent) {
      if (rescanBouncesBtnText) rescanBouncesBtnText.textContent = '⏳ Scanning Inbox...';
      if (rescanBouncesBtn) rescanBouncesBtn.disabled = true;
      if (bouncesClearList) bouncesClearList.innerHTML = '<div class="inbox-loading-placeholder">Scanning INBOX for "Address not found" / Mail Subsystem failure emails via IMAP...</div>';
      if (bouncesIndicationTitle) bouncesIndicationTitle.textContent = `Status: Scanning ${account}...`;
      if (bouncesIndicationText) bouncesIndicationText.textContent = 'Connecting to Gmail IMAP to detect delivery failure reports...';
      if (bouncesIndicationBadge) {
        bouncesIndicationBadge.textContent = 'SCANNING';
        bouncesIndicationBadge.className = 'callout-badge';
      }
    }

    try {
      const res = await fetch(`/api/bounces/preview?account=${encodeURIComponent(account)}&previewLimit=60`);
      const data = await res.json();
      if (!data.success && data.error) {
        throw new Error(data.error);
      }

      currentBounceData = data;
      renderBounceView();
      updateBounceStats();
    } catch (err) {
      console.warn('Failed to scan bounces:', err.message);
      if (bouncesClearList) {
        bouncesClearList.innerHTML = `<div class="bounces-empty-notice"><span class="empty-icon">⚠️</span><h4>Failed to scan inbox</h4><p>${err.message}</p></div>`;
      }
      if (bouncesIndicationTitle) bouncesIndicationTitle.textContent = 'Scan encountered a notice';
      if (bouncesIndicationText) bouncesIndicationText.textContent = err.message;
    } finally {
      if (rescanBouncesBtnText) rescanBouncesBtnText.textContent = '🔄 Rescan Inbox';
      if (rescanBouncesBtn) rescanBouncesBtn.disabled = false;
    }
  }

  // Update stats & user indication ("Bro, I'm deleting it")
  function updateBounceStats() {
    if (!currentBounceData) return;
    const clearCount = currentBounceData.clearToDeleteCount || 0;
    const doubtCount = currentBounceData.doubtReviewCount || 0;

    if (statBouncesClearCount) statBouncesClearCount.textContent = clearCount.toLocaleString();
    if (statBouncesDoubtCount) statBouncesDoubtCount.textContent = doubtCount.toLocaleString();
    if (tabCountClear) tabCountClear.textContent = clearCount.toLocaleString();
    if (tabCountDoubt) tabCountDoubt.textContent = doubtCount.toLocaleString();

    // Top Header Badge
    if (navBounceCountBadge) {
      navBounceCountBadge.textContent = clearCount > 0 ? `${clearCount.toLocaleString()} Bounces (Clean)` : `Inbox Clean ✅`;
    }

    // Account pill counter for active account
    const activePillCounter = document.querySelector(`.account-pill-btn[data-account="${activeBounceAccount}"] .pill-counter`);
    if (activePillCounter) {
      activePillCounter.textContent = clearCount.toLocaleString();
    }

    // Prominent Status Callout ("Bro, I'm deleting it")
    if (bouncesIndicationTitle && bouncesIndicationText && bouncesIndicationBadge) {
      if (clearCount > 0) {
        bouncesIndicationTitle.textContent = `Bro, ${clearCount.toLocaleString()} 'Address not found' failure emails detected in ${activeBounceAccount}!`;
        bouncesIndicationText.textContent = `All failed deliveries ready to move to Trash. Recruiter responses and ATS emails are 100% safe & untouched.`;
        bouncesIndicationBadge.textContent = 'READY TO PURGE';
        bouncesIndicationBadge.className = 'callout-badge';
      } else {
        bouncesIndicationTitle.textContent = `Bro, your INBOX in ${activeBounceAccount} is completely clean!`;
        bouncesIndicationText.textContent = `Zero 'Address not found' or Mail Delivery Subsystem failure emails in your inbox.`;
        bouncesIndicationBadge.textContent = 'CLEAN & SAFE';
        bouncesIndicationBadge.className = 'callout-badge tag-danger';
        bouncesIndicationBadge.style.color = '#10b981';
        bouncesIndicationBadge.style.borderColor = 'rgba(16, 185, 129, 0.4)';
        bouncesIndicationBadge.style.backgroundColor = 'rgba(16, 185, 129, 0.15)';
      }
    }
  }

  // Render cards
  function renderBounceView() {
    if (!currentBounceData) return;
    const items = currentBounceData.previewItems || [];
    const doubts = currentBounceData.doubtfulItems || [];
    const query = (bouncesSearchInput ? bouncesSearchInput.value : '').toLowerCase().trim();

    // 1. Render Clear to Delete Cards
    const filteredClear = items.filter(it => {
      if (!query) return true;
      const haystack = `${it.failedRecipient} ${it.reason} ${it.snippet} ${it.subjectClean}`.toLowerCase();
      return haystack.includes(query);
    });

    if (bouncesClearList) {
      if (filteredClear.length === 0) {
        if (currentBounceData.clearToDeleteCount === 0) {
          bouncesClearList.innerHTML = `
            <div class="bounces-empty-notice">
              <span class="empty-icon">🎉</span>
              <h4>Your Inbox is Clean!</h4>
              <p>Zero "Address not found" or Mail Delivery Subsystem bounce emails in <strong>${activeBounceAccount}</strong>.</p>
            </div>`;
        } else {
          bouncesClearList.innerHTML = `
            <div class="bounces-empty-notice">
              <span class="empty-icon">🔍</span>
              <h4>No matching failure emails</h4>
              <p>No bounce emails matched your search keyword.</p>
            </div>`;
        }
      } else {
        bouncesClearList.innerHTML = filteredClear.map(it => `
          <div class="bounce-card bounce-card-danger" data-uid="${it.uid}">
            <div class="bounce-card-header">
              <div class="bounce-header-left">
                <span class="bounce-card-tag tag-danger">🔴 CLEAR TO DELETE</span>
                <span class="bounce-failed-recipient">🎯 ${escapeHtml(it.failedRecipient || 'Unknown Recipient')}</span>
              </div>
              <span class="bounce-card-date">${escapeHtml(it.dateStr || '')}</span>
            </div>
            <div class="bounce-card-body">
              <div class="bounce-meta-row">
                <span>From: <strong>${escapeHtml(it.fromClean || 'Mail Delivery Subsystem')}</strong></span>
                <span>•</span>
                <span>Subject: <strong>${escapeHtml(it.subjectClean || '')}</strong></span>
              </div>
              <div class="bounce-snippet-text">${escapeHtml(it.snippet || 'No error transcript snippet')}</div>
            </div>
            <div class="bounce-card-footer">
              <div class="bounce-reason-label">
                <span>⚡ Failure Reason:</span>
                <strong>${escapeHtml(it.reason || 'Address not found')}</strong>
              </div>
              <div class="bounce-footer-actions">
                <button type="button" class="btn-tiny btn-subtle btn-inspect-snippet" data-uid="${it.uid}">👁️ Full Diagnostic</button>
                <button type="button" class="btn-card-delete btn-single-purge" data-uid="${it.uid}" data-recipient="${escapeHtml(it.failedRecipient || '')}">🗑️ Delete to Trash</button>
              </div>
            </div>
          </div>
        `).join('');

        // Wire single purge buttons
        bouncesClearList.querySelectorAll('.btn-single-purge').forEach(btn => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const uid = parseInt(btn.getAttribute('data-uid'), 10);
            const recip = btn.getAttribute('data-recipient') || '';
            executeSinglePurge(uid, recip);
          });
        });

        // Wire inspect buttons
        bouncesClearList.querySelectorAll('.btn-inspect-snippet').forEach(btn => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const uid = parseInt(btn.getAttribute('data-uid'), 10);
            const item = items.find(i => i.uid === uid);
            if (item) openSnippetModal(item);
          });
        });
      }
    }

    // 2. Render Doubtful Cards
    if (bouncesDoubtList) {
      if (doubts.length === 0) {
        bouncesDoubtList.innerHTML = `
          <div class="bounces-empty-notice">
            <span class="empty-icon">✅</span>
            <h4>Zero Ambiguous Messages</h4>
            <p>Every scanned failure is a confirmed 100% Mail Delivery Subsystem / Postmaster bounce. Recruiter replies are completely protected.</p>
          </div>`;
      } else {
        bouncesDoubtList.innerHTML = doubts.map(it => `
          <div class="bounce-card bounce-card-doubt" data-uid="${it.uid}">
            <div class="bounce-card-header">
              <div class="bounce-header-left">
                <span class="bounce-card-tag tag-warning">⚠️ REVIEW NEEDED (DOUBTFUL)</span>
                <span class="bounce-failed-recipient">❓ ${escapeHtml(it.failedRecipient || it.fromClean || 'Unknown')}</span>
              </div>
              <span class="bounce-card-date">${escapeHtml(it.dateStr || '')}</span>
            </div>
            <div class="bounce-card-body">
              <div class="bounce-meta-row">
                <span>From: <strong>${escapeHtml(it.fromClean || '')}</strong></span>
                <span>•</span>
                <span>Subject: <strong>${escapeHtml(it.subjectClean || '')}</strong></span>
              </div>
              <div class="bounce-snippet-text">${escapeHtml(it.snippet || 'No error transcript snippet')}</div>
            </div>
            <div class="bounce-card-footer">
              <div class="bounce-reason-label" style="color: #fbbf24;">
                <span>⚠️ Note:</span>
                <strong>${escapeHtml(it.reason || 'Manual confirmation needed')}</strong>
              </div>
              <div class="bounce-footer-actions">
                <button type="button" class="btn-tiny btn-subtle btn-inspect-snippet" data-uid="${it.uid}">👁️ Inspect Snippet</button>
                <button type="button" class="btn-tiny btn-subtle btn-keep-item" data-uid="${it.uid}">🛡️ Keep in Inbox</button>
                <button type="button" class="btn-card-delete btn-single-purge" data-uid="${it.uid}" data-recipient="${escapeHtml(it.failedRecipient || '')}">🗑️ Delete to Trash</button>
              </div>
            </div>
          </div>
        `).join('');

        bouncesDoubtList.querySelectorAll('.btn-single-purge').forEach(btn => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const uid = parseInt(btn.getAttribute('data-uid'), 10);
            const recip = btn.getAttribute('data-recipient') || '';
            executeSinglePurge(uid, recip);
          });
        });

        bouncesDoubtList.querySelectorAll('.btn-keep-item').forEach(btn => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const card = btn.closest('.bounce-card');
            if (card) {
              card.style.opacity = '0.4';
              card.style.pointerEvents = 'none';
              showToast('Marked as Kept in Inbox.', 'info');
            }
          });
        });

        bouncesDoubtList.querySelectorAll('.btn-inspect-snippet').forEach(btn => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const uid = parseInt(btn.getAttribute('data-uid'), 10);
            const item = doubts.find(i => i.uid === uid);
            if (item) openSnippetModal(item);
          });
        });
      }
    }
  }

  // Search input filter
  if (bouncesSearchInput) {
    bouncesSearchInput.addEventListener('input', () => {
      renderBounceView();
    });
  }

  // Rescan button
  if (rescanBouncesBtn) {
    rescanBouncesBtn.addEventListener('click', () => {
      loadBounceScanner(activeBounceAccount);
    });
  }

  // Open Purge Modal
  if (openPurgeModalBtn) {
    openPurgeModalBtn.addEventListener('click', () => {
      const clearCount = currentBounceData ? (currentBounceData.clearToDeleteCount || 0) : 0;
      if (clearCount === 0) {
        showToast('Bro, your INBOX has zero bounce emails to delete! It is already clean.', 'info');
        return;
      }

      if (purgeModalIndicationTitle) {
        purgeModalIndicationTitle.textContent = `"Bro, I'm deleting ${clearCount.toLocaleString()} bounce emails!"`;
      }
      if (purgeModalIndicationSub) {
        purgeModalIndicationSub.innerHTML = `These failure emails will be moved directly from <strong>${activeBounceAccount}</strong> INBOX to <code id="purgeTrashFolderLabel">${currentBounceData.trashFolder || '[Gmail]/Bin'}</code>.`;
      }
      if (purgeProgressBox) purgeProgressBox.classList.add('hidden');
      if (confirmBouncePurgeBtn) confirmBouncePurgeBtn.disabled = false;
      if (confirmBouncePurgeBtnText) confirmBouncePurgeBtnText.textContent = 'Yes, Clean My Inbox Now ➔';

      if (bouncePurgeModal) bouncePurgeModal.classList.remove('hidden');
    });
  }

  // Close Purge Modal
  if (closeBouncePurgeModalBtn) closeBouncePurgeModalBtn.addEventListener('click', () => bouncePurgeModal?.classList.add('hidden'));
  if (cancelBouncePurgeBtn) cancelBouncePurgeBtn.addEventListener('click', () => bouncePurgeModal?.classList.add('hidden'));

  // Confirm Purge Execution ("Bro, I'm deleting it")
  if (confirmBouncePurgeBtn) {
    confirmBouncePurgeBtn.addEventListener('click', async () => {
      const clearCount = currentBounceData ? (currentBounceData.clearToDeleteCount || 0) : 0;
      if (confirmBouncePurgeBtn) confirmBouncePurgeBtn.disabled = true;
      if (confirmBouncePurgeBtnText) confirmBouncePurgeBtnText.textContent = '⏳ Bro, deleting bounce emails...';

      if (purgeProgressBox) purgeProgressBox.classList.remove('hidden');
      if (purgeProgressBarFill) purgeProgressBarFill.style.width = '35%';
      if (purgeProgressText) purgeProgressText.textContent = `Moving ${clearCount.toLocaleString()} failure emails to Trash via IMAP...`;
      if (purgeProgressPercent) purgeProgressPercent.textContent = '35%';

      if (bouncesIndicationTitle) bouncesIndicationTitle.textContent = `Bro, I'm deleting ${clearCount.toLocaleString()} bounce emails right now...`;
      if (bouncesIndicationText) bouncesIndicationText.textContent = `Executing IMAP UID MOVE to Trash for ${activeBounceAccount}...`;
      if (bouncesIndicationBadge) {
        bouncesIndicationBadge.textContent = 'PURGING INBOX';
        bouncesIndicationBadge.className = 'callout-badge fill-danger';
      }

      try {
        const res = await fetch('/api/bounces/purge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            account: activeBounceAccount,
            deleteAllConfirmed: true,
            purgeSentMail: true,
            failedRecipients: currentBounceData ? (currentBounceData.failedRecipients || []) : []
          })
        });

        const data = await res.json();
        if (!data.success && data.error) {
          throw new Error(data.error);
        }

        const inboxCount = data.purgedCount || 0;
        const sentCount = data.purgedSentCount || 0;
        const total = inboxCount + sentCount;

        if (purgeProgressBarFill) purgeProgressBarFill.style.width = '100%';
        if (purgeProgressPercent) purgeProgressPercent.textContent = '100%';
        if (purgeProgressText) {
          purgeProgressText.textContent = sentCount > 0 
            ? `Done! Moved ${inboxCount} inbox notice(s) and ${sentCount} sent email(s) to Trash.`
            : `Done! Moved ${inboxCount} emails to Trash.`;
        }

        const msg = sentCount > 0
          ? `🎉 Bro, successfully moved ${inboxCount} bounce notice(s) from INBOX and ${sentCount} original email(s) from Sent Mail to Trash! Zero trace left in Gmail.`
          : `🎉 Bro, successfully moved ${inboxCount} bounce emails to Trash! Inbox is clean.`;

        showToast(msg, 'success');

        setTimeout(() => {
          if (bouncePurgeModal) bouncePurgeModal.classList.add('hidden');
          loadBounceScanner(activeBounceAccount);
          loadBounceHistory();
        }, 1200);

      } catch (err) {
        console.error('Purge error:', err);
        showToast(`Purge failed: ${err.message}`, 'error');
        if (confirmBouncePurgeBtn) confirmBouncePurgeBtn.disabled = false;
        if (confirmBouncePurgeBtnText) confirmBouncePurgeBtnText.textContent = 'Retry Clean';
      }
    });
  }

  // Single Item Purge
  async function executeSinglePurge(uid, recipient) {
    if (!uid) return;
    const card = document.querySelector(`.bounce-card[data-uid="${uid}"]`);
    if (card) {
      card.style.opacity = '0.5';
      card.style.pointerEvents = 'none';
    }

    try {
      const res = await fetch('/api/bounces/purge-single', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          account: activeBounceAccount,
          uid
        })
      });

      const data = await res.json();
      if (!data.success && data.error) {
        throw new Error(data.error);
      }

      showToast(`Moved bounce for ${recipient || 'recipient'} to Trash!`, 'success');
      if (card) card.remove();

      // Decrement count in state
      if (currentBounceData && currentBounceData.clearToDeleteCount > 0) {
        currentBounceData.clearToDeleteCount--;
        updateBounceStats();
      }
    } catch (err) {
      showToast(`Failed to delete message: ${err.message}`, 'error');
      if (card) {
        card.style.opacity = '1';
        card.style.pointerEvents = 'auto';
      }
    }
  }

  // Diagnostic Snippet Modal
  function openSnippetModal(item) {
    currentSnippetItem = item;
    if (snippetModalRecipient) snippetModalRecipient.textContent = item.failedRecipient || 'Unknown Recipient';
    if (snippetModalReason) snippetModalReason.textContent = item.reason || 'Delivery Failure';
    if (snippetModalDate) snippetModalDate.textContent = item.dateStr || 'Unknown Date';
    if (snippetModalBodyText) snippetModalBodyText.textContent = item.snippet || 'No error transcript available.';

    if (bounceSnippetModal) bounceSnippetModal.classList.remove('hidden');
  }

  if (closeBounceSnippetModalBtn) closeBounceSnippetModalBtn.addEventListener('click', () => bounceSnippetModal?.classList.add('hidden'));
  if (dismissSnippetModalBtn) dismissSnippetModalBtn.addEventListener('click', () => bounceSnippetModal?.classList.add('hidden'));
  if (deleteFromSnippetModalBtn) {
    deleteFromSnippetModalBtn.addEventListener('click', () => {
      if (currentSnippetItem && currentSnippetItem.uid) {
        executeSinglePurge(currentSnippetItem.uid, currentSnippetItem.failedRecipient);
        if (bounceSnippetModal) bounceSnippetModal.classList.add('hidden');
      }
    });
  }

  // Load Audit History
  async function loadBounceHistory() {
    if (!bouncesHistoryList) return;
    try {
      const res = await fetch('/api/bounces/history');
      const data = await res.json();
      const list = data.history || [];

      if (tabCountHistory) tabCountHistory.textContent = list.length.toString();

      // Update total purged stat
      const totalPurged = list.reduce((sum, h) => sum + (h.totalPurged || (h.purgedCount || 0) + (h.purgedSentCount || 0)), 0);
      if (statBouncesTotalPurged) statBouncesTotalPurged.textContent = totalPurged.toLocaleString();

      if (list.length === 0) {
        bouncesHistoryList.innerHTML = `<div class="bounces-empty-notice"><span class="empty-icon">📋</span><h4>No Purge History Yet</h4><p>When you delete delivery failure emails, audit records will appear here.</p></div>`;
      } else {
        bouncesHistoryList.innerHTML = list.map(h => {
          const d = new Date(h.timestamp);
          const timeFormatted = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
          const dateFormatted = d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
          const folder = h.trashFolder || '[Gmail]/Bin';
          const count = h.purgedCount || 0;
          const sentCount = h.purgedSentCount || 0;

          let summaryText = '';
          if (h.action === 'purge_sent_mail') {
            summaryText = `Safely moved <strong>${sentCount}</strong> failed sent email(s) from Sent Mail (<code>${escapeHtml(h.sentFolder || '[Gmail]/Sent Mail')}</code>) into Trash.`;
          } else if (sentCount > 0) {
            summaryText = `Safely moved <strong>${count}</strong> bounce notice(s) from INBOX and <strong>${sentCount}</strong> original email(s) from Sent Mail into Trash. Zero trace left in Gmail.`;
          } else {
            summaryText = `Safely moved <strong>${count}</strong> 'Address not found' delivery failure notices from INBOX into Trash.`;
          }

          return `
            <div class="bounce-history-card">
              <div class="history-card-header">
                <div class="history-badge-group">
                  <span class="history-status-badge">
                    <span class="pulse-dot-red" style="background:#10b981; box-shadow:0 0 6px #10b981; width:5px; height:5px;"></span>
                    PURGE COMPLETED
                  </span>
                  <span class="history-account-chip">
                    <span class="pill-badge-dot" style="background: ${h.account.includes('tiwari') ? '#3b82f6' : h.account.includes('creative') ? '#10b981' : '#a855f7'}; width:6px; height:6px;"></span>
                    ${escapeHtml(h.account)}
                  </span>
                  <span class="history-folder-chip">
                    📁 ${escapeHtml(folder)}
                  </span>
                </div>
                <span class="history-timestamp">${dateFormatted} • ${timeFormatted}</span>
              </div>
              <div class="history-card-body">
                <div class="history-summary-text">
                  ${summaryText}
                </div>
                <div class="history-protection-pill">
                  🛡️ Recruiter replies & ATS: 100% untouched
                </div>
              </div>
            </div>
          `;
        }).join('');
      }
    } catch (e) {
      console.warn('Failed to load history:', e.message);
    }
  }

  // -------------------------------------------------------------
  // Initial Boot
  // -------------------------------------------------------------
  verifySmtpConnection();
  checkDefaultResume();
  loadSavedContacts();
  loadVaultData();
  loadValidationStats(); // Initial fetch of RFC 5321 deliverability stats
  loadInboxResponses(); // Initial fetch of recruiter responses
  loadBounceScanner(activeBounceAccount, { silent: true }); // Pre-fetch bounce count for badge
  loadBounceHistory(); // Fetch audit history
  updateManualDetectedCount();
  updateLivePreview();
  startCampaignPolling(); // Polls manual campaign
  pollAutonomousStatus(); // Initial fetch
  setInterval(pollAutonomousStatus, 1000); // 1-second live polling for autonomous engine!
  setInterval(loadValidationStats, 5000); // Keep RFC 5321 validation stats fresh every 5s!
  setInterval(loadInboxResponses, 30000); // Auto-refresh Inbox Radar responses every 30s!

  // =====================================================
  // FOREIGN COMPANY TRACKER
  // =====================================================
  const foreignTable = document.getElementById('foreignTableBody');
  const foreignSummary = document.getElementById('foreignCountBar');
  const foreignFooter = document.getElementById('foreignTableFooter');
  const foreignSearch = document.getElementById('foreignSearchInput');
  const foreignStatus = document.getElementById('foreignStatusFilter');
  const foreignRegion = document.getElementById('foreignRegionFilter');
  const foreignRefresh = document.getElementById('refreshForeignBtn');
  const foreignPrev = document.getElementById('foreignPreviousPage');
  const foreignNext = document.getElementById('foreignNextPage');
  const foreignPageSize = 25;
  let foreignCompanies = [];
  let foreignPage = 1;
  let foreignLoadState = 'idle';

  function externalHttpUrl(value) {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
    } catch {
      return '';
    }
  }

  function getForeignStatus(company) {
    if (company.status === 'sent') return 'sent';
    if (company.status === 'bounced') return 'bounced';
    if (!company.status || company.status === 'not_sent') return 'not_sent';
    return 'failed';
  }

  function showForeignTableMessage(message) {
    foreignTable.innerHTML = '<tr><td colspan="7" class="table-empty-row">' + escapeHtml(message) + '</td></tr>';
    foreignFooter.classList.add('hidden');
  }

  function applyForeignFilters() {
    if (foreignLoadState !== 'ready') return;
    const search = foreignSearch.value.trim().toLowerCase();
    const rows = foreignCompanies.filter(company =>
      (!search || [company.company, company.domain, company.email].some(value => String(value || '').toLowerCase().includes(search))) &&
      (foreignStatus.value === 'all' || (foreignStatus.value === 'replied' ? company.hasReply : (getForeignStatus(company) === foreignStatus.value || (foreignStatus.value === 'failed' && getForeignStatus(company) === 'bounced')))) &&
      (foreignRegion.value === 'all' || company.type === foreignRegion.value)
    );
    foreignSummary.textContent = `${rows.length.toLocaleString()} of ${foreignCompanies.length.toLocaleString()} companies`;
    if (rows.length === 0) {
      showForeignTableMessage(foreignCompanies.length ? 'No companies match these filters.' : 'The foreign directory is empty.');
      return;
    }
    const totalPages = Math.ceil(rows.length / foreignPageSize);
    foreignPage = Math.min(foreignPage, totalPages);
    const offset = (foreignPage - 1) * foreignPageSize;
    const statusLabels = { sent: 'SMTP accepted', bounced: 'Bounced', failed: 'Failed / skipped', not_sent: 'Pending' };
    foreignTable.innerHTML = rows.slice(offset, offset + foreignPageSize).map((company, index) => {
      const status = getForeignStatus(company);
      const website = company.domain ? externalHttpUrl('https://' + company.domain) : '';
      const reply = externalHttpUrl(company.gmailSearchUrl);
      const sentDate = new Date(company.sentAt);
      const date = company.sentAt && !Number.isNaN(sentDate.getTime())
        ? sentDate.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
        : '—';
      const domainHtml = website
        ? '<a href="' + escapeHtml(website) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(company.domain) + '</a>'
        : escapeHtml(company.domain || '');
      const replyHtml = company.hasReply
        ? (reply ? '<a class="directory-reply" href="' + escapeHtml(reply) + '" target="_blank" rel="noopener noreferrer">View reply ↗</a>'
          : '<span class="directory-reply">Reply received</span>')
        : '';
      return `<tr>
        <td>${offset + index + 1}</td>
        <td><strong>${escapeHtml(company.company || company.domain || 'Unnamed company')}</strong><div class="directory-domain">${domainHtml} ${replyHtml}</div></td>
        <td class="directory-email">${escapeHtml(company.email || '—')}</td>
        <td>${escapeHtml(company.type || 'Foreign')}</td>
        <td><span class="directory-status status-${status}">${statusLabels[status]}</span></td>
        <td>${escapeHtml(date)}</td>
        <td>${escapeHtml(company.senderAccount || '—')}</td>
      </tr>`;
    }).join('');
    document.getElementById('foreignPageLabel').textContent = `Page ${foreignPage} of ${totalPages}`;
    foreignPrev.disabled = foreignPage <= 1;
    foreignNext.disabled = foreignPage >= totalPages;
    foreignFooter.classList.remove('hidden');
  }

  async function loadForeignCompanies() {
    if (foreignLoadState === 'loading') return;
    foreignLoadState = 'loading';
    foreignRefresh.disabled = true;
    foreignSummary.textContent = 'Loading company directory…';
    showForeignTableMessage('Loading companies…');
    try {
      const response = await fetch(`${API_BASE}/api/foreign-companies`);
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.companies)) throw new Error('Directory unavailable');
      foreignCompanies = data.companies;
      const stats = { fStatTotal: data.total, fStatSent: data.sentCount, fStatFailed: data.failedCount, fStatPending: data.pendingCount, fStatReply: data.replyCount };
      for (const [id, value] of Object.entries(stats)) document.getElementById(id).textContent = (value || 0).toLocaleString();
      const oldRegion = foreignRegion.value;
      foreignRegion.replaceChildren(new Option('All regions', 'all'));
      for (const [region, names] of Object.entries(data.byRegion || {}).sort(([a], [b]) => a.localeCompare(b))) {
        foreignRegion.add(new Option(`${region} (${names.length})`, region));
      }
      foreignRegion.value = Array.from(foreignRegion.options).some(option => option.value === oldRegion) ? oldRegion : 'all';
      foreignLoadState = 'ready';
      applyForeignFilters();
    } catch {
      foreignLoadState = 'error';
      foreignSummary.textContent = 'Directory unavailable';
      showForeignTableMessage('Could not load companies. Use Refresh to try again.');
    } finally {
      foreignRefresh.disabled = false;
    }
  }

  function resetForeignPage() {
    foreignPage = 1;
    applyForeignFilters();
  }
  foreignSearch.addEventListener('input', resetForeignPage);
  foreignStatus.addEventListener('change', resetForeignPage);
  foreignRegion.addEventListener('change', resetForeignPage);
  foreignRefresh.addEventListener('click', loadForeignCompanies);
  foreignPrev.addEventListener('click', () => {
    if (foreignPage > 1) foreignPage--;
    applyForeignFilters();
  });
  foreignNext.addEventListener('click', () => {
    foreignPage++;
    applyForeignFilters();
  });

  // =====================================================
  // 17. Technical Job & Assessment Radar Controller (Mandatory Verification)
  // =====================================================
  let allOpportunities = [];
  let currentOppCategory = 'all';
  let opportunityLoadState = 'idle';
  const oppGrid = document.getElementById('oppCardsGrid');
  const oppSummary = document.getElementById('oppResultSummary');
  const oppRefresh = document.getElementById('refreshOppBtn');
  const oppReset = document.getElementById('oppResetFiltersBtn');
  const oppMore = document.getElementById('oppShowMoreBtn');
  const oppPageSize = 24;
  let oppVisibleCount = oppPageSize;

  function isVerifiedOpportunity(opp) {
    return opp.freshness?.state === 'checked';
  }

  function getOpportunitySkills(opp) {
    const skills = opp.skills || opp.tags;
    if (Array.isArray(skills)) return skills;
    return typeof skills === 'string' ? skills.split(/[,;]+/).map(skill => skill.trim()).filter(Boolean) : [];
  }

  async function loadOpportunities() {
    if (opportunityLoadState === 'loading') return;
    opportunityLoadState = 'loading';
    oppRefresh.disabled = true;
    oppMore.classList.add('hidden');
    oppReset.classList.add('hidden');
    oppGrid.innerHTML = '<p class="radar-empty-state">Loading listings…</p>';
    oppSummary.textContent = 'Loading listings…';

    try {
      const [listResponse, statsResponse] = await Promise.all([
        fetch(`${API_BASE}/api/opportunities?limit=1000`),
        fetch(`${API_BASE}/api/opportunities/stats`).catch(() => null)
      ]);
      if (!listResponse.ok) throw new Error('Unable to load listings');
      const data = await listResponse.json();
      if (!Array.isArray(data.opportunities)) throw new Error('Invalid listings response');
      allOpportunities = data.opportunities;
      const stats = statsResponse?.ok ? await statsResponse.json().catch(() => ({})) : {};
      const counts = {
        oppStatTotal: stats.totalActive ?? allOpportunities.length,
        oppStatAts: stats.atsCount,
        oppStatMumbai: stats.mumbaiCount,
        oppStatRemoteIndia: stats.remoteIndiaCount,
        oppStatLinkedin: stats.linkedinCount,
        oppStatNaukri: stats.naukriCount,
        oppStatWellfound: stats.wellfoundCount,
        oppCountAll: allOpportunities.length,
        oppSavedCount: allOpportunities.filter(opp => opp.isSaved).length
      };
      for (const [id, count] of Object.entries(counts)) document.getElementById(id).textContent = count ?? '—';
      opportunityLoadState = 'ready';
      applyOppFilters();
    } catch {
      opportunityLoadState = 'error';
      oppGrid.innerHTML = '<p class="radar-empty-state" role="alert">Could not load listings. Use Refresh to try again.</p>';
      oppSummary.textContent = 'Listings unavailable';
    } finally {
      oppRefresh.disabled = false;
    }
  }

  function applyOppFilters() {
    if (opportunityLoadState !== 'ready') return;
    const searchInput = document.getElementById('oppSearchInput');
    const search = searchInput ? searchInput.value.toLowerCase().trim() : '';

    let filtered = allOpportunities.slice();

    // 1-Click Category Filter
    if (currentOppCategory === 'saved') {
      filtered = filtered.filter(opp => opp.isSaved);
    } else if (currentOppCategory === 'verified') {
      filtered = filtered.filter(isVerifiedOpportunity);
    } else if (currentOppCategory === 'recheck') {
      filtered = filtered.filter(opp => !['checked', 'closed'].includes(opp.freshness?.state));
    } else if (currentOppCategory === 'closed') {
      filtered = filtered.filter(opp => opp.freshness?.state === 'closed');
    } else if (currentOppCategory === 'startups') {
      filtered = filtered.filter(o => {
        const text = ((o.platformKey || '') + ' ' + (o.platform || '') + ' ' + (o.company || '') + ' ' + (o.directApplyUrl || '') + ' ' + (o.sourceName || '')).toLowerCase();
        return text.includes('wellfound') || text.includes('ashby') || text.includes('greenhouse') || text.includes('startup') || text.includes('workatastartup') || text.includes('yc');
      });
    } else if (currentOppCategory === 'internships') {
      filtered = filtered.filter(o => {
        const text = ((o.role || '') + ' ' + (o.title || '') + ' ' + (o.description || '') + ' ' + (o.category || '')).toLowerCase();
        return text.includes('intern') || text.includes('trainee') || text.includes('fellow');
      });
    } else if (currentOppCategory === 'platform_linkedin') {
      filtered = filtered.filter(o => (o.platformKey || o.platform || '').toLowerCase().includes('linkedin'));
    } else if (currentOppCategory === 'platform_naukri') {
      filtered = filtered.filter(o => (o.platformKey || o.platform || '').toLowerCase().includes('naukri'));
    } else if (currentOppCategory === 'platform_wellfound') {
      filtered = filtered.filter(o => (o.platformKey || o.platform || '').toLowerCase().includes('wellfound'));
    } else if (currentOppCategory === 'platform_ats') {
      filtered = filtered.filter(o => (o.platformKey || o.platform || '').toLowerCase().includes('ats') || (o.directApplyUrl || '').includes('greenhouse') || (o.directApplyUrl || '').includes('ashby'));
    } else if (currentOppCategory === 'mumbai') {
      filtered = filtered.filter(o => /mumbai|powai|andheri|navi mumbai|thane|bkc|goregaon|lower parel/i.test((o.location || '') + ' ' + (o.workMode || '')));
    } else if (currentOppCategory === 'remote') {
      filtered = filtered.filter(o => /remote/i.test((o.workMode || '') + ' ' + (o.location || '')));
    }

    // Keyword Search
    if (search) {
      filtered = filtered.filter(o => {
        const text = [
          o.role || '',
          o.company || '',
          getOpportunitySkills(o).join(' '),
          o.eligibility || '',
          o.location || '',
          o.description || '',
          o.platform || ''
        ].join(' ').toLowerCase();
        return text.includes(search);
      });
    }

    renderOpportunities(filtered);
  }

  function formatDeadlineBadge(isoOrDateStr) {
    if (!isoOrDateStr) return '';
    try {
      const d = new Date(isoOrDateStr);
      if (isNaN(d.getTime())) return escapeHtml(isoOrDateStr);
      const now = new Date();
      const diffDays = Math.ceil((d.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
      const formatted = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
      if (diffDays < 0) {
        return '<span style="color:#f85149;font-weight:600;">⏰ Closed on ' + formatted + '</span>';
      } else if (diffDays === 0) {
        return '<span style="color:#e3b341;font-weight:700;">⏰ Closes today (' + formatted + ')</span>';
      } else if (diffDays <= 7) {
        return '<span style="color:#e3b341;font-weight:600;">⏳ Closes in ' + diffDays + ' day' + (diffDays > 1 ? 's' : '') + ' (' + formatted + ')</span>';
      }
      return '<span>⏰ Deadline: ' + formatted + ' (' + diffDays + ' days left)</span>';
    } catch (e) {
      return escapeHtml(isoOrDateStr);
    }
  }

  function renderOpportunities(list) {
    const visible = list.slice(0, oppVisibleCount);
    oppSummary.textContent = visible.length === list.length
      ? `${list.length.toLocaleString()} ${list.length === 1 ? 'listing' : 'listings'}`
      : `Showing ${visible.length.toLocaleString()} of ${list.length.toLocaleString()} listings`;
    oppMore.classList.toggle('hidden', visible.length === list.length);
    oppReset.classList.toggle('hidden', list.length > 0 || (currentOppCategory === 'all' && !oppSearchInput.value.trim()));

    if (list.length === 0) {
      const message = !allOpportunities.length
        ? 'There are no listings in the catalog yet.'
        : currentOppCategory === 'saved' && !oppSearchInput.value.trim()
          ? 'Save a listing to find it here.'
          : 'No listings match these filters.';
      oppGrid.innerHTML = '<p class="radar-empty-state">' + message + '</p>';
      return;
    }

    oppGrid.innerHTML = visible.map(opp => {
      // Platform Styling
      const pKey = (opp.platformKey || opp.platform || '').toLowerCase();
      let platformClass = 'opp-platform-ats';
      let platformBadge = opp.platformBadge || 'Direct ATS';
      let platformName = opp.platform || 'Direct ATS';

      if (pKey.includes('linkedin')) {
        platformClass = 'opp-platform-linkedin';
        platformBadge = 'LinkedIn';
        platformName = 'LinkedIn';
      } else if (pKey.includes('naukri')) {
        platformClass = 'opp-platform-naukri';
        platformBadge = 'Naukri';
        platformName = 'Naukri.com';
      } else if (pKey.includes('wellfound')) {
        platformClass = 'opp-platform-wellfound';
        platformBadge = 'Wellfound';
        platformName = 'Wellfound';
      } else if (pKey.includes('indeed')) {
        platformClass = 'opp-platform-indeed';
        platformBadge = 'Indeed';
        platformName = 'Indeed';
      }

      // Location rule styling
      const isMumbai = /mumbai|thane|navi mumbai|powai|bkc|andheri|goregaon/i.test((opp.location || '') + ' ' + (opp.workMode || ''));
      const locTagClass = isMumbai ? 'opp-loc-mumbai' : 'opp-loc-remote';
      const locLabel = opp.location || opp.workMode || 'Location unavailable';

      // Category Tag Styling
      let catClass = 'opp-tag-sde';
      let catLabel = 'Software';
      const rLower = (opp.role || opp.title || '').toLowerCase();
      if (opp.category === 'genai' || /ai|llm|rag|agent|genai/i.test(rLower)) {
        catClass = 'opp-tag-genai';
        catLabel = 'AI & LLM';
      } else if (opp.category === 'ml_data' || /ml|machine learning|data engineer/i.test(rLower)) {
        catClass = 'opp-tag-ml';
        catLabel = 'ML & Data';
      } else if (/fullstack|full stack|mern/i.test(rLower)) {
        catClass = 'opp-tag-sde';
        catLabel = 'Full Stack';
      } else if (/intern/i.test(rLower)) {
        catClass = 'opp-tag-genai';
        catLabel = 'Internship';
      }

      // Salary Evidence Display
      const comp = opp.compensation || { isUndisclosed: true };
      const compHtml = (!comp.isUndisclosed && comp.amountMonthlyInr)
        ? '<div class="opp-salary-box"><i data-lucide="badge-dollar-sign" style="width:13px;height:13px;color:#34d399;"></i> ' + escapeHtml(comp.raw || ('₹' + comp.amountMonthlyInr.toLocaleString() + ' / mo')) + '</div>'
        : '';

      const freshness = opp.freshness || { state: 'unknown' };
      const freshnessLabels = { checked: 'Recently checked', stale: 'Needs recheck', closed: 'Closed', unknown: 'Couldn’t verify' };
      const lastChecked = freshness.checkedOn ? 'Last checked ' + freshness.checkedOn : 'No check date available';
      const deadline = freshness.deadline ? ' · Deadline ' + freshness.deadline : '';
      const roleTitle = opp.role || opp.title || 'Technical Role';
      const skillsList = getOpportunitySkills(opp);
      const tagsHtml = skillsList.slice(0, 3).map(t => '<span class="opp-tag">' + escapeHtml(t) + '</span>').join('');
      const applyLink = freshness.state === 'closed' ? '' : externalHttpUrl(opp.directApplyUrl) || externalHttpUrl(opp.sourceUrl);
      const companyName = opp.company || 'Tech Company';

      return '<article class="opp-card" data-id="' + escapeHtml(opp.id) + '">' +
          '<div>' +
            '<div class="opp-card-header">' +
              '<span class="opp-platform-badge ' + platformClass + '">' +
                '<span class="dot-brand"></span>' +
                escapeHtml(platformBadge) +
              '</span>' +
              '<span class="opp-verif-badge freshness-' + freshness.state + '">' + freshnessLabels[freshness.state] + '</span>' +
            '</div>' +

            '<div class="opp-card-company-row">' +
              '<div class="opp-card-company" title="' + escapeHtml(companyName) + '">' +
                '<i data-lucide="building" style="width:13px;height:13px;color:#94a3b8;flex-shrink:0;"></i>' +
                '<span>' + escapeHtml(companyName) + '</span>' +
              '</div>' +
              '<span class="opp-tag ' + locTagClass + '">' +
                '<i data-lucide="map-pin" style="width:11px;height:11px;"></i> ' + escapeHtml(locLabel) +
              '</span>' +
            '</div>' +

            '<h3 class="opp-card-title" title="' + escapeHtml(roleTitle) + '">' + escapeHtml(roleTitle) + '</h3>' +

            '<p class="listing-freshness">' + escapeHtml(lastChecked + deadline) + '</p>' +
            compHtml +

            '<div class="opp-badge-group">' +
              '<span class="opp-tag ' + catClass + '">' + catLabel + '</span>' +
              tagsHtml +
            '</div>' +
          '</div>' +

          '<div class="opp-card-footer">' +
            '<button type="button" class="opp-btn-pitch" data-opp-action="pitch">Draft email</button>' +
            '<button type="button" class="opp-btn-pitch" data-opp-action="save" aria-pressed="' + Boolean(opp.isSaved) + '">' + (opp.isSaved ? 'Saved' : 'Save') + '</button>' +
            (applyLink
              ? '<a href="' + escapeHtml(applyLink) + '" target="_blank" rel="noopener noreferrer" class="opp-btn-apply">Apply ↗</a>'
              : '<span class="opp-link-unavailable">' + (freshness.state === 'closed' ? 'Applications closed' : 'No application link') + '</span>') +
          '</div>' +
          (opp.id ? '<label class="opp-status-label">Application status<select data-opp-action="status">' +
            ['unapplied', 'saved', 'applied', 'interviewing', 'offer', 'rejected'].map(status =>
              '<option value="' + status + '"' + ((opp.applicationStatus || 'unapplied') === status ? ' selected' : '') + '>' +
              status.charAt(0).toUpperCase() + status.slice(1) + '</option>'
            ).join('') + '</select></label>' : '') +
        '</article>';
    }).join('');

    // Instant Lucide Icons render
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }

  async function toggleSaveOpp(id) {
    try {
      const res = await fetch(API_BASE + '/api/opportunities/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ opportunityId: id })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Could not save the opportunity.');
      const opp = allOpportunities.find(o => o.id === id);
      if (opp) opp.isSaved = data.isSaved;
      document.getElementById('oppSavedCount').textContent = allOpportunities.filter(item => item.isSaved).length;
      showToast(data.isSaved ? 'Opportunity saved to bookmarks! 🔖' : 'Bookmark removed.', 'info');
      applyOppFilters();
    } catch (err) {
      showToast('Error saving opportunity: ' + err.message, 'error');
    }
  };

  async function updateOppStatus(id, status, select) {
    try {
      const res = await fetch(API_BASE + '/api/opportunities/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ opportunityId: id, status: status })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Could not update the application status.');
      const opp = allOpportunities.find(o => o.id === id);
      if (opp) opp.applicationStatus = status;
      showToast('Status updated to: ' + status, 'success');
    } catch (err) {
      select.value = allOpportunities.find(opp => opp.id === id)?.applicationStatus || 'unapplied';
      showToast('Error updating status: ' + err.message, 'error');
    }
  };

  async function draftOppPitch(id) {
    const opp = allOpportunities.find(o => o.id === id);
    if (!opp) return;

    showToast('Preparing personalized draft pitch...', 'info');
    try {
      const res = await fetch(API_BASE + '/api/opportunities/draft-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ opportunityId: id })
      });
      const draftData = await res.json();
      if (!res.ok || !draftData.draft) throw new Error(draftData.error || 'Could not prepare the draft.');
      const draftObj = draftData.draft;

      const modal = document.getElementById('oppPitchModal');
      const companyEl = document.getElementById('oppPitchCompany');
      const roleEl = document.getElementById('oppPitchRole');
      const recipEl = document.getElementById('oppPitchRecipient');
      const subjEl = document.getElementById('oppPitchSubject');
      const bodyEl = document.getElementById('oppPitchBody');
      const directApplyLink = document.getElementById('oppPitchApplyDirectBtn');

      const roleTitle = opp.role || opp.title || 'Technical Role';
      if (companyEl) companyEl.value = draftData.company || opp.company;
      if (roleEl) roleEl.value = draftData.role || roleTitle;
      if (recipEl) {
        const contact = opp.contactEmail || opp.recruiterEmail;
        recipEl.value = typeof contact === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact) ? contact : '';
      }
      if (subjEl) subjEl.value = draftObj.subject || ('Application: ' + roleTitle + ' - Ketan Tiwari');
      if (bodyEl) bodyEl.value = draftObj.body || '';
      if (directApplyLink) {
        const applyUrl = opp.freshness?.state === 'closed' ? '' : externalHttpUrl(opp.directApplyUrl) || externalHttpUrl(opp.sourceUrl);
        directApplyLink.classList.toggle('hidden', !applyUrl);
        if (applyUrl) directApplyLink.href = applyUrl;
        else directApplyLink.removeAttribute('href');
      }

      if (modal) {
        modal.classList.remove('hidden');
        modal.querySelector('#oppPitchCloseHeaderBtn').focus();
      }
    } catch (err) {
      showToast('Error preparing pitch draft: ' + err.message, 'error');
    }
  };

  let lastDraftButton = null;
  oppGrid.addEventListener('click', async event => {
    const button = event.target.closest('button[data-opp-action]');
    const id = button?.closest('[data-id]')?.dataset.id;
    if (!id || button.disabled) return;
    button.disabled = true;
    try {
      if (button.dataset.oppAction === 'save') await toggleSaveOpp(id);
      else {
        lastDraftButton = button;
        await draftOppPitch(id);
      }
    } finally {
      button.disabled = false;
    }
  });
  oppGrid.addEventListener('change', async event => {
    const select = event.target.closest('select[data-opp-action="status"]');
    const id = select?.closest('[data-id]')?.dataset.id;
    if (!id) return;
    select.disabled = true;
    try {
      await updateOppStatus(id, select.value, select);
    } finally {
      select.disabled = false;
    }
  });
  oppMore.addEventListener('click', () => {
    oppVisibleCount += oppPageSize;
    applyOppFilters();
  });
  oppReset.addEventListener('click', () => {
    oppSearchInput.value = '';
    oppSearchInput.dispatchEvent(new Event('input'));
    document.querySelector('#oppCategoryTabs [data-cat="all"]').click();
    oppSearchInput.focus();
  });

  // Metric Strip & Category Mapping
  const metricCategoryMap = {
    'total': 'all',
    'ats': 'platform_ats',
    'mumbai': 'mumbai',
    'remote': 'remote',
    'linkedin': 'platform_linkedin',
    'naukri': 'platform_naukri',
    'wellfound': 'platform_wellfound'
  };

  // Category filter tabs
  const catPills = document.querySelectorAll('#oppCategoryTabs .opp-cat-pill');
  catPills.forEach(pill => {
    pill.addEventListener('click', () => {
      catPills.forEach(p => {
        p.classList.toggle('active', p === pill);
        p.setAttribute('aria-pressed', String(p === pill));
      });
      oppVisibleCount = oppPageSize;
      currentOppCategory = pill.getAttribute('data-cat') || 'all';
      applyOppFilters();
    });
  });

  // Metric strip click handlers
  document.querySelectorAll('#opportunitiesView .metric-pill').forEach(pill => {
    pill.style.cursor = 'pointer';
    pill.addEventListener('click', () => {
      const metricType = pill.getAttribute('data-metric');
      const targetCat = metricCategoryMap[metricType] || 'all';
      const targetPill = document.querySelector(`#oppCategoryTabs [data-cat="${targetCat}"]`);
      if (targetPill) {
        targetPill.click();
        targetPill.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
      }
    });
  });

  // Quick Search Bar with Instant Clear Button
  const oppSearchInput = document.getElementById('oppSearchInput');
  const oppSearchClearBtn = document.getElementById('oppSearchClearBtn');

  if (oppSearchInput) {
    oppSearchInput.addEventListener('input', () => {
      oppVisibleCount = oppPageSize;
      if (oppSearchClearBtn) {
        if (oppSearchInput.value.trim().length > 0) {
          oppSearchClearBtn.classList.remove('hidden');
        } else {
          oppSearchClearBtn.classList.add('hidden');
        }
      }
      applyOppFilters();
    });
  }

  if (oppSearchClearBtn) {
    oppSearchClearBtn.addEventListener('click', () => {
      if (oppSearchInput) {
        oppSearchInput.value = '';
        oppVisibleCount = oppPageSize;
        oppSearchInput.focus();
        oppSearchClearBtn.classList.add('hidden');
        applyOppFilters();
      }
    });
  }

  const hiringScanButton = document.getElementById('discoverLiveOppBtn');
  const hiringScanStatus = document.getElementById('hiringScanStatus');
  const hiringScanDate = document.getElementById('hiringScanDate');
  const hiringResults = document.getElementById('hiringDriveResults');
  const hiringModes = document.querySelectorAll('[data-hiring-mode]');
  const hiringScans = new Map();
  const hiringErrors = new Map();
  const hiringBusy = new Set();
  const hiringRequested = new Map();
  const hiringDayFormat = new Intl.DateTimeFormat('en-IN', {
    weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata'
  });
  const hiringTimeFormat = new Intl.DateTimeFormat('en-IN', {
    hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata'
  });
  const hiringDateTime = new Intl.DateTimeFormat('en-IN', {
    day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata'
  });
  const hiringMode = 'mumbai';
  let hiringFilter = 'all';

  function renderHiringScan() {
    const saved = hiringScans.get(hiringMode);
    const error = hiringErrors.get(hiringMode);
    const busy = hiringBusy.has(hiringMode);
    const allItems = saved?.items || [];
    const items = allItems.filter(item => hiringFilter === 'all' || item.kind === hiringFilter);
    hiringScanButton.disabled = busy;
    hiringScanButton.textContent = busy ? 'Scanning Mumbai…' : 'Scan Mumbai';
    hiringModes.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.hiringMode === hiringFilter)));
    hiringScanStatus.textContent = busy
      ? 'Searching sources and checking dates and application details…'
      : error || (saved?.scannedAt
        ? `${items.length} ${items.length === 1 ? 'opportunity' : 'opportunities'} · Mumbai region`
        : 'Scan for Mumbai internships, tech jobs and walk-ins with direct application pages.');
    hiringScanStatus.classList.toggle('hiring-error', Boolean(error) && !busy);
    hiringScanDate.textContent = saved?.scannedAt
      ? `Last scan ${hiringDateTime.format(new Date(saved.scannedAt))} IST · ${saved.boardsChecked || 0} company boards${saved.searched === 0 ? ' · Web search quota unavailable; walk-in coverage limited' : saved.searched < saved.queries ? ' · Some search sources unavailable' : ''}`
      : '';
    hiringResults.replaceChildren();
    if (!items.length && saved?.scannedAt && !busy && !error) {
      const empty = document.createElement('p');
      empty.className = 'radar-empty-state';
      empty.textContent = allItems.length ? 'No results in this category.' : 'No listings met the Mumbai location and application checks in this scan.';
      hiringResults.append(empty);
    }
    for (const item of items) {
      const card = document.createElement('article');
      card.className = 'hiring-result';
      const kind = document.createElement('span');
      const labels = { internship: 'Internship', job: 'Tech job', 'walk-in': 'Walk-in' };
      kind.className = 'hiring-result-kind';
      kind.textContent = labels[item.kind] || 'Listing';
      const heading = document.createElement('h2');
      heading.textContent = item.title;
      const employer = document.createElement('p');
      employer.textContent = `${item.company} · ${item.location}`;
      const details = document.createElement('p');
      const day = item.eventOn ? hiringDayFormat.format(new Date(item.eventOn + 'T12:00:00+05:30')) : (item.workMode || 'Company listing');
      const timing = item.startsAt ? ` · ${hiringTimeFormat.format(item.startsAt)}${item.endsAt ? '–' + hiringTimeFormat.format(item.endsAt) : ''} IST` : '';
      const deadline = item.registrationCutoff ? ` · Apply by ${hiringDateTime.format(item.registrationCutoff)} IST`
        : item.registrationDay ? ` · Apply by ${hiringDayFormat.format(new Date(item.registrationDay + 'T12:00:00+05:30'))}` : '';
      details.textContent = day + timing + deadline;
      const actions = document.createElement('div');
      actions.className = 'hiring-result-actions';
      const href = externalHttpUrl(item.applyUrl);
      if (href) {
        const action = document.createElement('a');
        action.href = href;
        action.target = '_blank';
        action.rel = 'noopener noreferrer';
        action.className = 'btn-primary';
        action.textContent = item.kind === 'job' || item.kind === 'internship'
          ? 'Company application ↗' : item.directApply ? 'Apply / register ↗' : 'Open drive notice ↗';
        actions.append(action);
      }
      if (item.sourceUrl !== item.applyUrl && externalHttpUrl(item.sourceUrl)) {
        const source = document.createElement('a');
        source.href = item.sourceUrl;
        source.target = '_blank';
        source.rel = 'noopener noreferrer';
        source.textContent = 'Source ↗';
        actions.append(source);
      }
      const context = document.createElement('p');
      context.textContent = [item.sourceName, item.slotRequired ? 'Confirm your slot before attending' : ''].filter(Boolean).join(' · ');
      card.append(kind, heading, employer, details);
      if (item.requirements) {
        const requirements = document.createElement('p');
        requirements.textContent = item.requirements;
        card.append(requirements);
      }
      card.append(actions, context);
      hiringResults.append(card);
    }
  }

  async function loadHiringScans() {
    const mode = hiringMode;
    if (hiringBusy.has(mode)) return;
    const version = (hiringRequested.get(mode) || 0) + 1;
    hiringRequested.set(mode, version);
    try {
      const res = await fetch(`${API_BASE}/api/opportunities/hiring-drives?mode=${mode}`);
      const data = await res.json();
      if (version !== hiringRequested.get(mode)) return;
      if (!res.ok) throw new Error(data.error || 'Unable to load the last scan.');
      hiringScans.set(mode, data);
    } catch (err) {
      if (version === hiringRequested.get(mode) && !hiringScans.has(mode)) hiringErrors.set(mode, err.message);
    }
    if (mode === hiringMode) renderHiringScan();
  }

  hiringModes.forEach(button => button.addEventListener('click', () => {
    hiringFilter = button.dataset.hiringMode;
    renderHiringScan();
  }));

  hiringScanButton.addEventListener('click', async () => {
    const mode = hiringMode;
    if (hiringBusy.has(mode)) return;
    hiringRequested.set(mode, (hiringRequested.get(mode) || 0) + 1);
    hiringBusy.add(mode);
    hiringErrors.delete(mode);
    renderHiringScan();
    try {
      const res = await fetch(`${API_BASE}/api/opportunities/hiring-drives/scan`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Hiring scan failed.');
      hiringScans.set(mode, data);
    } catch (err) {
      hiringErrors.set(mode, err.message);
    } finally {
      hiringBusy.delete(mode);
      if (mode === hiringMode) renderHiringScan();
    }
  });

  oppRefresh.addEventListener('click', loadOpportunities);
  setInterval(() => {
    if (!opportunitiesView.classList.contains('hidden')) loadHiringScans();
  }, 60000);
  renderHiringScan();

  // Pitch modal handlers
  const oppPitchModal = document.getElementById('oppPitchModal');
  const oppPitchCloseBtn = document.getElementById('oppPitchCloseBtn');
  const oppPitchCopyBtn = document.getElementById('oppPitchCopyBtn');

  const oppPitchCloseHeaderBtn = document.getElementById('oppPitchCloseHeaderBtn');

  function closeOpportunityDraft() {
    oppPitchModal.classList.add('hidden');
    lastDraftButton?.focus();
  }

  if (oppPitchCloseBtn && oppPitchModal) {
    oppPitchCloseBtn.addEventListener('click', () => {
      closeOpportunityDraft();
    });
  }

  if (oppPitchCloseHeaderBtn && oppPitchModal) {
    oppPitchCloseHeaderBtn.addEventListener('click', () => {
      closeOpportunityDraft();
    });
  }

  if (oppPitchModal) {
    oppPitchModal.addEventListener('click', (e) => {
      if (e.target === oppPitchModal) {
        closeOpportunityDraft();
      }
    });
    oppPitchModal.addEventListener('keydown', event => {
      if (event.key !== 'Tab') return;
      const controls = [...oppPitchModal.querySelectorAll('button:not([disabled]), input, textarea, a[href]')]
        .filter(control => control.getClientRects().length > 0);
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    });
  }

  if (oppPitchCopyBtn) {
    oppPitchCopyBtn.addEventListener('click', () => {
      const subj = (document.getElementById('oppPitchSubject') || {}).value || '';
      const body = (document.getElementById('oppPitchBody') || {}).value || '';
      const textToCopy = 'Subject: ' + subj + '\n\n' + body;
      navigator.clipboard.writeText(textToCopy).then(() => {
        showToast('Pitch copied to clipboard! 📋', 'success');
      }).catch(() => {
        showToast('Failed to copy pitch to clipboard', 'error');
      });
    });
  }

  // Global escape listener for modals
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!oppPitchModal.classList.contains('hidden')) closeOpportunityDraft();
      document.querySelectorAll('.modal-overlay:not(.hidden)').forEach(modal => {
        modal.classList.add('hidden');
      });
    }
  });

});

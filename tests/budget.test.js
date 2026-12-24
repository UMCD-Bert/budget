// Browser-tests voor het Budget-scherm (v3.70+). Draait tegen de echte index.html in een iframe,
// met een in-memory Supabase-vervanger (mock-supabase.js) en verzonnen testdata (fixture.js).
// Uitvoeren: serveer de projectmap (python3 -m http.server) en open /tests/run.html.
window.runBudgetTests = async function (w) {
  const results = [];
  // let/const-variabelen van het app-script staan niet op window; lees ze via eval in het iframe.
  const g = name => w.eval(name);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const click = el => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  const check = (naam, ok, detail) => results.push({ naam, ok: !!ok, detail: detail === undefined ? '' : String(detail) });
  const near = (a, b) => Math.abs(a - b) < 0.005;
  const $ = id => w.document.getElementById(id);
  const dbAssigned = (cat, month) => w.__db.budget_months.filter(r => String(r.category_id) === String(cat) && r.month === month).map(r => Number(r.assigned));

  // --- Gemeenschappelijke testgegevens met de native app (golden/budget-golden.json) ---
  // Dezelfde invoer en verwachte uitkomst worden in BudgetKern (Swift) gecontroleerd; wijzigt de rekenregel hier,
  // werk dan het bestand bij (zie tests/golden/README.md) en draai ook de Swift-tests.
  {
    const gold = await (await fetch('golden/budget-golden.json?' + Date.now())).json();
    const inv = gold.invoer, verw = gold.verwacht;
    const perId = {}; inv.transacties.forEach(t => { perId[t.id] = t; });
    const eind = '2026-11-01';
    const rawG = { cats: inv.categorieen, monthStr: inv.maand, startStr: inv.maand, endStr: eind, todayStr: inv.vandaag, budgetRows: inv.begroting, txns: inv.transacties,
      splits: inv.splitsingen.map(sp => ({ ...sp, transactions: { date: perId[sp.transaction_id].date } })),
      recurring: inv.herhalend.filter(r => r.active && r.next_date >= inv.maand && r.next_date < eind), accounts: inv.rekeningen, stagingCount: inv.teVerwerkenBankboekingen };
    const mg = w.deriveBudgetModel(rawG);
    const gelijkMap = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].every(k => near(a[k] || 0, b[k] || 0));
    check('Golden: toegewezen, besteed en cumulatieven', gelijkMap(mg.assignedMap, verw.toegewezen) && gelijkMap(mg.cumAssignedMap, verw.cumulatiefToegewezen) && gelijkMap(mg.spentMap, verw.besteed) && gelijkMap(mg.cumSpentMap, verw.cumulatiefBesteed) && gelijkMap(mg.expectedMap, verw.verwacht));
    check('Golden: Klaar om toe te wijzen, overschrijding en totaal saldo', near(mg.rta, verw.klaarOmToeTeWijzen) && near(mg.rtaBefore, verw.klaarVoorOverschrijding) && near(mg.overspend, verw.overschrijding) && near(mg.combinedTotal, verw.totaalSaldo), `${mg.rta} / ${verw.klaarOmToeTeWijzen}`);
    check('Golden: tellers (zonder categorie, wacht op bank, te verwerken)', mg.noCategory === verw.zonderCategorie && mg.waiting === verw.wachtOpBank && mg.staging === verw.teVerwerken);

    // v3.78: wat telt als "uitgave zonder categorie". Zelfde gevallen in KernTests.swift (ZonderCategorieTests).
    const typen = [['checking', 9001], ['investment', 9002], ['cash', 9003], ['savings', 9004]];
    const accs = inv.rekeningen.concat(typen.map(([type, id]) => ({ id, name: type, type, scope: 'prive', bank: null, starting_balance: 0 })));
    const tx = (id, acc, extra) => ({ id, account_id: acc, category_id: null, payee: 'Winkel', amount: -10, date: inv.vandaag, cleared: true, link_type: null, ...extra });
    const tel = nieuwe => w.deriveBudgetModel({ ...rawG, accounts: accs, txns: inv.transacties.concat(nieuwe) }).noCategory - mg.noCategory;
    check('Zonder categorie: een gewone uitgave telt', tel([tx(90001, 9001)]) === 1);
    check('Zonder categorie: beleggings-, contant- en spaarrekening tellen niet', tel([tx(90002, 9002), tx(90003, 9003), tx(90004, 9004)]) === 0);
    check('Zonder categorie: "Correctie" telt niet, ook niet in hoofdletters', tel([tx(90005, 9001, { payee: 'Correctie' }), tx(90006, 9001, { payee: ' CORRECTIE ' })]) === 0);
    check('Zonder categorie: bewust zonder categorie telt niet', tel([tx(90007, 9001, { bewust_zonder_categorie: true })]) === 0);
    check('Zonder categorie: overschrijving, inkomst en toekomst tellen niet', tel([tx(90008, 9001, { link_type: 'transfer' }), tx(90009, 9001, { amount: 10 }), tx(90010, 9001, { date: '2099-01-01' })]) === 0);
    check('Zonder categorie: wel Klaar om toe te wijzen: het bedrag gaat er nog steeds van af', near(w.deriveBudgetModel({ ...rawG, accounts: accs, txns: inv.transacties.concat([tx(90011, 9001, { bewust_zonder_categorie: true })]) }).rta, mg.rta - 10));
  }

  // --- v3.86: schone lei. Zelfde getallen als SchoneLeiTests in BudgetKern. ---
  {
    const t = (id, date, amount, category_id) => ({ id, account_id: 1, category_id, date, amount, payee: 'x', cleared: true, link_type: null });
    const basis = {
      cats: [{ id: 1, parent_id: null, name: 'Boodschappen', type: 'expense' }, { id: 2, parent_id: null, name: 'Vakantie', type: 'reservation' }, { id: 3, parent_id: null, name: 'Salaris', type: 'income' }],
      accounts: [{ id: 1, scope: 'prive', type: 'checking', starting_balance: 1000 }],
      budgetRows: [{ category_id: 1, month: '2026-12-01', assigned: 100 }, { category_id: 2, month: '2026-12-01', assigned: 200 }, { category_id: 1, month: '2027-01-01', assigned: 50 }],
      txns: [t(1, '2026-12-05', 500, 3), t(2, '2026-12-10', -130, 1), t(3, '2026-12-12', -40, null), t(4, '2027-01-05', -20, 1)],
      splits: [{ transaction_id: 3, category_id: 1, amount: -25, transactions: { date: '2026-12-12' } }, { transaction_id: 3, category_id: 2, amount: -15, transactions: { date: '2026-12-12' } }],
      recurring: [], stagingCount: 0, startMaand: '2027-01-01'
    };
    const reken = (maand, vandaag) => w.deriveBudgetModel({ ...basis, monthStr: maand, startStr: maand, endStr: maand === '2026-12-01' ? '2027-01-01' : '2027-02-01', todayStr: vandaag });
    const rest = (mm, id) => (mm.cumAssignedMap[id] || 0) + (mm.cumSpentMap[id] || 0);
    const dec = reken('2026-12-01', '2026-12-20'), jan = reken('2027-01-01', '2027-01-15'), vooruit = reken('2027-01-01', '2026-12-20'), terug = reken('2026-12-01', '2027-01-15');
    check('Schone lei: vóór 1 januari verandert er niets', near(rest(dec, 1), -55) && near(rest(dec, 2), 185) && near(dec.rta, 1095) && near(dec.overspend, 55), dec.rta);
    check('Schone lei: in januari beginnen uitgaven op nul, reserveringen gaan mee', near(rest(jan, 1), 30) && near(rest(jan, 2), 185) && near(jan.rta, 1095) && near(jan.overspend, 0), jan.rta);
    check('Schone lei: januari vooruit plannen in december', near(rest(vooruit, 1), 30) && near(vooruit.rta, 1095), vooruit.rta);
    check('Schone lei: december terugkijken houdt de oude standen', near(rest(terug, 1), -55) && near(terug.rta, 1095) && near(terug.overspend, 0), terug.rta);
    check('Schone lei: zonder startmaand de oude regel', near(w.deriveBudgetModel({ ...basis, startMaand: null, monthStr: '2027-01-01', startStr: '2027-01-01', endStr: '2027-02-01', todayStr: '2027-01-15' }).overspend, 25));
  }

  // De rest van de tests gebruikt data rond "vandaag"; daar doet de schone lei niet mee.
  w.eval('BUDGET_START_MAAND = null');
  await w.loadBudget();

  // --- Basis: getallen kloppen met de database ---
  const m = g('budgetModel'), raw = g('budgetRaw');
  const prive = raw.accounts.filter(a => a.scope === 'prive');
  const saldoPrive = prive.reduce((s, a) => s + Number(a.starting_balance), 0) + raw.txns.filter(t => t.date <= raw.todayStr && prive.some(a => String(a.id) === String(t.account_id))).reduce((s, t) => s + Number(t.amount), 0);
  const leaves = raw.cats.filter(c => !raw.cats.some(x => x.parent_id === c.id) && c.id !== 9);
  const rest = id => (m.cumAssignedMap[id] || 0) + (m.cumSpentMap[id] || 0);
  const somPositief = leaves.reduce((s, c) => s + Math.max(0, rest(c.id)), 0);
  check('Klaar om toe te wijzen = saldo privé - som van de positieve categorieën (YNAB-regel)', near(m.rta, saldoPrive - somPositief), `rta=${m.rta} verwacht=${saldoPrive - somPositief}`);
  check('Overschrijding Hobby (€50) is afgetrokken', near(m.rtaBefore - m.rta, 50), m.rtaBefore - m.rta);
  check('Teller zonder categorie = 1 uitgave', m.noCategory === 1, m.noCategory);
  check('Teller wacht op de bank = 1', m.waiting === 1, m.waiting);
  check('Aandacht-kader toont rood, zonder categorie en wacht', ['rood', 'zonder categorie', 'wacht'].every(t => $('budget-attention').innerText.includes(t)));
  check('Hobby is rood en heeft Dek af; Boodschappen niet', !!w.document.querySelector('[data-cover="6"]') && !w.document.querySelector('[data-cover="4"]'));
  check('Groep met rood staat standaard open, groep zonder rood dicht', (() => {
    const st = n => { const h = [...w.document.querySelectorAll('[data-budget-toggle]')].find(e => e.querySelector('.cat-name').textContent.includes(n)); return h && h.dataset.open; };
    return st('Vrije tijd') === '1' && st('Huishouden') === '0';
  })());

  // --- v3.78: vinkje "Bewust zonder categorie" in het transactieformulier ---
  {
    const bewustZichtbaar = () => $('txn-detail-bewust-wrap').style.display !== 'none';
    await w.openTxnDetail(null);
    $('txn-detail-amount').value = '12'; await wait(700);
    check('Bewust zonder categorie: zichtbaar bij een uitgave zonder categorie', bewustZichtbaar());
    $('txn-detail-bewust').checked = true;
    const l = w.eval('txnDetailLeafOptions').find(x => Number(x.id) === 4);
    $('txn-detail-category-search').value = l.label; await wait(700);
    check('Bewust zonder categorie: verdwijnt (en wordt uitgevinkt) zodra er een categorie is', !bewustZichtbaar() && !$('txn-detail-bewust').checked);
    $('txn-detail-category-search').value = ''; await wait(700);
    click($('txn-detail-type-income')); await wait(700);
    check('Bewust zonder categorie: niet bij een inkomst', !bewustZichtbaar());
    click($('txn-detail-close'));
  }

  // --- v3.79: een nieuwe transactie op een betaalrekening met bankkoppeling begint onbevestigd ---
  {
    const betaal = w.__db.accounts.find(a => a.id === 1), zaak = w.__db.accounts.find(a => a.id === 3);
    const wijzig = (el, v) => { el.value = v; el.dispatchEvent(new w.Event('change', { bubbles: true })); };
    const hintZichtbaar = () => $('txn-detail-cleared-hint').style.display !== 'none' && $('txn-detail-cleared-hint').textContent.includes('bankkoppeling');
    check('Bevestigd-standaard: de regel (type + koppeling) staat in één functie', w.defaultClearedForAccount({ type: 'checking', enable_banking_account_uid: 'x' }) === false && w.defaultClearedForAccount({ type: 'checking', enable_banking_account_uid: null }) === true
      && w.defaultClearedForAccount({ type: 'savings', enable_banking_account_uid: 'x' }) === true && w.defaultClearedForAccount(undefined) === true);
    await w.openTxnDetail(null);
    check('Bevestigd-standaard: zonder bankkoppeling staat het vinkje aan, zonder hint', $('txn-detail-cleared').checked && !hintZichtbaar());
    click($('txn-detail-close'));
    betaal.enable_banking_account_uid = 'tst';
    await w.openTxnDetail(null);
    check('Bevestigd-standaard: betaalrekening met bankkoppeling begint onbevestigd, met uitleg', !$('txn-detail-cleared').checked && hintZichtbaar());
    wijzig($('txn-detail-account'), '2');
    check('Bevestigd-standaard: wisselen naar een rekening zonder koppeling zet het vinkje aan', $('txn-detail-cleared').checked && !hintZichtbaar());
    wijzig($('txn-detail-account'), '1');
    check('Bevestigd-standaard: en terug naar de gekoppelde rekening zet het weer uit', !$('txn-detail-cleared').checked && hintZichtbaar());
    $('txn-detail-cleared').checked = true; $('txn-detail-cleared').dispatchEvent(new w.Event('change', { bubbles: true }));
    wijzig($('txn-detail-account'), '2'); wijzig($('txn-detail-account'), '1');
    check('Bevestigd-standaard: een eigen keuze van de gebruiker blijft staan bij het wisselen van rekening', $('txn-detail-cleared').checked);
    click($('txn-detail-close'));
    // Bewerken verandert het vinkje van een bestaande transactie niet.
    const bestaand = w.__db.transactions.find(t => t.account_id === 1 && t.cleared === true);
    await w.openTxnDetail(bestaand.id);
    check('Bevestigd-standaard: een bestaande bevestigde transactie blijft bevestigd bij het bewerken', $('txn-detail-cleared').checked && !hintZichtbaar());
    click($('txn-detail-close'));
    // Zakelijk formulier: zelfde regel.
    zaak.enable_banking_account_uid = 'tst-zak';
    await w.openZakTxnModal();
    check('Bevestigd-standaard: ook het zakelijke formulier begint onbevestigd op een gekoppelde betaalrekening', !$('zak-txn-cleared').checked && $('zak-txn-cleared-hint').style.display !== 'none');
    click($('zak-txn-cancel') || $('zak-txn-modal-bg'));
    delete zaak.enable_banking_account_uid;
    await w.openZakTxnModal();
    check('Bevestigd-standaard: zakelijk zonder koppeling blijft bevestigd', $('zak-txn-cleared').checked && $('zak-txn-cleared-hint').style.display === 'none');
    click($('zak-txn-cancel') || $('zak-txn-modal-bg'));
    delete betaal.enable_banking_account_uid;
  }

  // --- Vaste tabbalk onderaan mag geen inhoud verbergen ---
  w.scrollTo(0, 99999);
  await wait(100);
  const onderkant = [...w.document.querySelectorAll('#tab-budget *')].filter(e => e.offsetParent !== null).reduce((mx, e) => Math.max(mx, e.getBoundingClientRect().bottom), 0);
  check('Onderkant van het Budget-scherm ligt boven de tabbalk', onderkant <= $('app-nav').getBoundingClientRect().top + 0.5, `inhoud ${Math.round(onderkant)} / tabbalk ${Math.round($('app-nav').getBoundingClientRect().top)}`);
  w.scrollTo(0, 0);

  // --- Uitklappen en bedrag aanpassen halen niets opnieuw op ---
  let calls = w.__calls.length;
  click(w.document.querySelector('[data-budget-toggle="3"]'));
  click(w.document.querySelector('[data-expand-toggle="4"]'));
  check('Open- en uitklappen doet geen database-aanvraag', w.__calls.length === calls, w.__calls.length - calls);
  const rtaVoor = m.rta;
  const inp = w.document.querySelector('input.assign[data-cat="4"]');
  inp.value = '450'; inp.dispatchEvent(new w.Event('change', { bubbles: true }));
  calls = w.__calls.length;
  await wait(900);
  const thisMonth = raw.monthStr;
  check('Bedrag wordt opgeslagen in de database', dbAssigned(4, thisMonth)[0] === 450, dbAssigned(4, thisMonth));
  check('Na opslaan geen volledige herlaad van transacties', !w.__calls.slice(calls).includes('transactions'));
  check('Klaar om toe te wijzen daalt met de extra €50', near(g('budgetModel').rta, rtaVoor - 50), g('budgetModel').rta - rtaVoor);

  // --- Dek af ---
  click(w.document.querySelector('[data-cover="6"]'));
  await wait(100);
  check('Dek af opent met het tekort ingevuld (€50)', $('cover-modal-bg').classList.contains('open') && $('cover-amount').value === '50', $('cover-amount').value);
  check('Hobby zelf staat niet in de bronlijst', ![...w.document.querySelectorAll('#cover-source option')].some(o => o.value === '6'));
  click($('cover-save')); await wait(50);
  check('Opslaan zonder bron geeft een melding en schrijft niets', $('cover-error').textContent.includes('Kies') && dbAssigned(6, thisMonth)[0] === 100);
  $('cover-source').value = '7'; $('cover-source').dispatchEvent(new w.Event('change'));
  click($('cover-save')); await wait(400);
  check('Dek af verschuift €50 van Uitgaan naar Hobby', dbAssigned(6, thisMonth)[0] === 150 && dbAssigned(7, thisMonth)[0] === 100, JSON.stringify([dbAssigned(6, thisMonth), dbAssigned(7, thisMonth)]));
  check('Hobby is niet meer rood en Klaar om toe te wijzen steeg met €50', !w.document.querySelector('[data-cover="6"]') && near(g('budgetModel').rta, rtaVoor - 50 + 50), g('budgetModel').rta);

  // --- Bedragen aanpassen (groep) ---
  const grp5 = w.document.querySelector('[data-budget-toggle="5"]');
  if (grp5.dataset.open !== '1') click(grp5); // zonder rood staat de groep dicht; eerst openen
  click(w.document.querySelector('[data-edit-group="5"]'));
  const rows = [...w.document.querySelectorAll('#ba-rows .ba-input')];
  check('Bedragen-scherm toont de categorieën van de groep', rows.length === 2, rows.length);
  rows[0].value = '120';
  click($('ba-save')); await wait(300);
  check('Groepsbewerking slaat alleen het gewijzigde bedrag op', dbAssigned(6, thisMonth)[0] === 120 && dbAssigned(7, thisMonth)[0] === 100, JSON.stringify([dbAssigned(6, thisMonth), dbAssigned(7, thisMonth)]));

  // --- Alleen rood ---
  // Door de groepsbewerking hierboven (Hobby 150 -> 120) is Hobby weer €30 te kort.
  check('Aandacht meldt Hobby opnieuw als rood (-€30)', $('budget-attention').innerText.includes('1 categorie rood'), $('budget-attention').innerText);
  click(w.document.querySelector('[data-attn="red"]'));
  const rijenRood = [...w.document.querySelectorAll('#budget-groups-expense .cat-row')];
  check('Alleen rood toont uitsluitend rode categorieën', rijenRood.length === 1 && !!rijenRood[0].querySelector('[data-cover]'), rijenRood.length);
  click(w.document.querySelector('[data-attn="red"]'));
  check('Nogmaals tikken zet het filter weer uit', !g('budgetOnlyRed'));

  // --- Zonder categorie -> Transacties ---
  click(w.document.querySelector('[data-attn="nocat"]'));
  await wait(800);
  const regels = [...w.document.querySelectorAll('#transactions-list .txn-row')].map(r => r.innerText);
  check('Zonder categorie toont alleen de uitgave zonder categorie', regels.length === 1 && regels[0].includes('Onbekend'), regels.length);
  click($('txn-category-filter-clear'));

  // --- Gedeeld kasboek: één ophaalronde voor alle schermen ---
  await wait(800); // laat eerdere, nog lopende laadacties (filter wissen) eerst afronden
  w.eval('invalidateLedger()');
  w.__calls.length = 0;
  await Promise.all([w.loadBudget(), w.loadAccounts(), w.loadTransactions()]);
  const nTxnCalls = w.__calls.filter(t => t === 'transactions').length;
  check('Budget, Rekeningen en Transacties halen samen het kasboek één keer op (+ maandlijst en wachtlijst)', nTxnCalls <= 3, nTxnCalls);
  check('Het kasboek staat daarna in de cache', g('ledgerCache') !== null);
  await w.eval("sb.from('transactions').insert({ account_id: 1, category_id: 4, payee: 'cachetest', amount: -1, date: '" + raw.todayStr + "', cleared: true })");
  check('Een schrijfactie op transacties maakt de cache ongeldig', g('ledgerCache') === null);
  w.eval('invalidateLedger()');
  const nieuw = await w.getLedger();
  check('Daarna bevat het kasboek de nieuwe transactie', nieuw.data.some(t => t.payee === 'cachetest' || (t.amount === -1 && t.category_id === 4)));

  // --- Budgetkaart in het transactieformulier (v3.75) ---
  {
    await w.loadBudget();
    const cardTekst = () => $('txn-detail-budget').style.display === 'none' ? '' : $('txn-detail-budget').innerText;
    const setCat = async id => { const l = w.eval('txnDetailLeafOptions').find(x => Number(x.id) === id); $('txn-detail-category-search').value = l ? l.label : ''; await wait(700); };
    await w.openTxnDetail(null);
    $('txn-detail-amount').value = '20';
    await setCat(4);
    check('Budgetkaart: een uitgave binnen het budget toont "Past in het budget" met de categorie', cardTekst().includes('Boodschappen') && cardTekst().includes('Past in het budget'), cardTekst());
    $('txn-detail-amount').value = '5000'; await wait(700);
    check('Budgetkaart: een te grote uitgave wordt rood met tekort en dekking', cardTekst().includes('Rood') && (cardTekst().includes('Te dekken uit') || cardTekst().includes('Geen enkele')), cardTekst());
    await setCat(null);
    check('Budgetkaart: zonder categorie gaat het van Klaar om toe te wijzen af', cardTekst().includes('Klaar om toe te wijzen'), cardTekst());
    click($('txn-detail-type-income'));
    await setCat(9);
    check('Budgetkaart: een inkomst toont wat er is ontvangen', cardTekst().includes('Inkomsten') && cardTekst().includes('Ontvangen'), cardTekst());
    $('txn-detail-amount').value = ''; await wait(700);
    check('Budgetkaart: zonder bedrag geen kaart', cardTekst() === '');
    click($('txn-detail-close'));
    await wait(700);
    check('Budgetkaart: verdwijnt als het formulier dicht gaat', cardTekst() === '');
    // Een bestaande transactie telt niet dubbel: ongewijzigd laat de kaart dezelfde stand zien als het Budget-scherm.
    await w.openTxnDetail(3);
    await wait(900);
    const mm = g('budgetModel'), restBoodschappen = (mm.cumAssignedMap[4] || 0) + (mm.cumSpentMap[4] || 0);
    check('Budgetkaart: een bestaande transactie wordt niet dubbel geteld', cardTekst().includes('→ ' + w.formatEuroWhole(restBoodschappen)), `${cardTekst()} / verwacht ${restBoodschappen}`);
    click($('txn-detail-close'));
    await wait(400);
  }

  // --- Koppel aan bestaande (bankboeking): datum én bedrag van de bank gaan het formulier in (v3.76) ---
  {
    await w.eval("sb.from('transactions').insert({ account_id: 1, category_id: 4, payee: 'Verwacht abonnement', amount: -135, date: '" + raw.todayStr + "', cleared: false })");
    const verwacht = w.__db.transactions.find(t => t.payee === 'Verwacht abonnement');
    const bankRij = { id: 'stg-koppel', account_id: 1, date: '2026-10-26', amount: -136.84 };
    const houder = w.document.createElement('div');
    houder.innerHTML = '<div class="recon-existing-list" style="display:none"></div>';
    w.document.body.appendChild(houder);
    await w.reconToggleExistingList(bankRij, houder, 'prive');
    const knop = [...houder.querySelectorAll('button')].find(b => b.textContent.includes('Verwacht abonnement'));
    check('Koppel aan bestaande: de onbevestigde transactie staat in de lijst', !!knop);
    if (knop) {
      click(knop);
      await wait(900);
      check('Koppel aan bestaande: het formulier krijgt het bankbedrag, de bankdatum en bevestigd', $('txn-detail-amount').value === '136.84' && $('txn-detail-date').value === '2026-10-26' && $('txn-detail-cleared').checked && w.getAmountType('txn-detail') === 'expense',
        `${$('txn-detail-amount').value} / ${$('txn-detail-date').value} / ${$('txn-detail-cleared').checked}`);
      click($('txn-detail-close'));
      await wait(400);
    }
    houder.remove();
  }

  // --- Bankkaart (v3.80): lijkt de boeking op een bestaande transactie, dan is 'Ja, koppel' de hoofdactie en 'Verwerk als' secundair ---
  {
    await w.eval("sb.from('transactions').insert([{ account_id: 1, category_id: 4, payee: 'Kaarttest', amount: -20, date: '2026-09-01', cleared: true }, { account_id: 1, category_id: 4, payee: 'Kaarttest', amount: -50.25, date: '" + raw.todayStr + "', cleared: false }])");
    w.__db.bank_transactions_staging.push(
      { id: 'kaart-1', account_id: 1, date: raw.todayStr, amount: -50.25, payee: 'Kaarttest', raw_description: 'Kaarttest', processed_at: null },
      { id: 'kaart-2', account_id: 1, date: raw.todayStr, amount: -61.10, payee: 'Kaarttest', raw_description: 'Kaarttest', processed_at: null });
    await w.loadStagingList('prive');
    await wait(300);
    const rijen = [...w.document.querySelectorAll('#bank-recon-list-prive .recon-item')];
    const metKoppel = rijen.find(r => r.querySelector('.recon-link-btn')), zonderKoppel = rijen.find(r => !r.querySelector('.recon-link-btn'));
    check('Bankkaart: bij een gelijkende transactie is Verwerk als secundair (btn-cancel)', !!metKoppel && !!metKoppel.querySelector('.recon-quick-btn.btn-cancel') && !metKoppel.querySelector('.recon-quick-btn.btn-save'), `${rijen.length} rijen`);
    check('Bankkaart: zonder gelijkende transactie blijft Verwerk als de hoofdactie (btn-save)', !!zonderKoppel && !!zonderKoppel.querySelector('.recon-quick-btn.btn-save'), `${rijen.length} rijen`);
    w.__db.bank_transactions_staging.length = 0;
    w.__db.transactions = w.__db.transactions.filter(t => t.payee !== 'Kaarttest');
    w.document.getElementById('bank-recon-list-prive').innerHTML = '';
  }

  // --- Koppelvoorstel bij een licht afwijkend bedrag (v3.81): premies en abonnementen worden duurder ---
  {
    const rij = { id: 'p1', account_id: 1, date: '2026-11-05', amount: -72.45, payee: 'VERZEKERAAR NOORD', raw_description: 'Prolongatie 05-11-2026' };
    const kand = (id, payee, amount, date, extra) => Object.assign({ id, account_id: 1, date: date || '2026-11-03', payee, amount, link_type: null }, extra || {});
    const m1 = w.findBankMatches([rij], [kand(1, 'Verzekeraar Noord premie', -66.75)]).get('p1');
    check('Koppelvoorstel: een verhoogde premie (+8,5%) met dezelfde naam wordt voorgesteld, als afwijkend bedrag', !!m1 && m1.cand.id === 1 && m1.inexact === true, JSON.stringify(m1 && { id: m1.cand.id, inexact: m1.inexact }));
    const m2 = w.findBankMatches([rij], [kand(1, 'Verzekeraar Noord premie', -66.75), kand(2, 'Verzekeraar Noord auto', -72.45)]).get('p1');
    check('Koppelvoorstel: bij evenveel naam-overlap gaat een exact bedrag voor een afwijkend bedrag', !!m2 && m2.cand.id === 2 && m2.inexact === false, JSON.stringify(m2 && { id: m2.cand.id }));
    const m2b = w.findBankMatches([rij], [kand(1, 'Verzekeraar Noord premie', -66.75), kand(2, 'Iets anders', -72.45)]).get('p1');
    check('Koppelvoorstel: een afwijkend bedrag met dezelfde naam gaat voor een exact bedrag met een andere naam', !!m2b && m2b.cand.id === 1 && m2b.inexact === true, JSON.stringify(m2b && { id: m2b.cand.id }));
    check('Koppelvoorstel: een afwijkend bedrag zonder overlap in de naam wordt niet voorgesteld', w.findBankMatches([rij], [kand(1, 'Boodschappen', -66.75)]).size === 0);
    check('Koppelvoorstel: meer dan 25% verschil wordt niet voorgesteld', w.findBankMatches([rij], [kand(1, 'Verzekeraar Noord', -150)]).size === 0);
    check('Koppelvoorstel: een ander teken wordt niet voorgesteld', w.findBankMatches([rij], [kand(1, 'Verzekeraar Noord', 66.75)]).size === 0);
    check('Koppelvoorstel: een overschrijving moet exact kloppen', w.findBankMatches([rij], [kand(1, 'Verzekeraar Noord', -66.75, '2026-11-03', { link_type: 'transfer' })]).size === 0);
    check('Koppelvoorstel: andere rekening en te ver weg tellen niet', w.findBankMatches([rij], [kand(1, 'Verzekeraar Noord', -66.75, '2026-11-03', { account_id: 2 }), kand(2, 'Verzekeraar Noord', -66.75, '2026-10-01')]).size === 0);
    const m3 = w.findBankMatches([rij], [kand(1, 'Verzekeraar Noord', -66.75), kand(2, 'Verzekeraar Noord auto', -68)]).get('p1');
    check('Koppelvoorstel: bij twee afwijkende kandidaten telt de ander als vergelijkbaar', !!m3 && m3.others === 1 && m3.inexact === true, JSON.stringify(m3 && { others: m3.others }));

    await w.eval("sb.from('transactions').insert([{ account_id: 1, category_id: 4, payee: 'Premietest', amount: -66.75, date: '" + raw.todayStr + "', cleared: false }])");
    w.__db.bank_transactions_staging.push({ id: 'premie-1', account_id: 1, date: raw.todayStr, amount: -72.45, payee: 'PREMIETEST NV', raw_description: 'Prolongatie', processed_at: null });
    await w.loadStagingList('prive');
    await wait(300);
    const kaart = w.document.querySelector('#bank-recon-list-prive .recon-item');
    const knop = kaart && kaart.querySelector('.recon-link-btn');
    check('Bankkaart: bij een afwijkend bedrag staat het verschil op de kaart en heet de knop "Ja, koppel en pas bedrag aan"',
      !!knop && knop.textContent === 'Ja, koppel en pas bedrag aan' && /de bank meldt/.test(kaart.textContent) && /5,70/.test(kaart.textContent), knop ? knop.textContent + ' | ' + kaart.textContent.slice(0, 200) : 'geen kaart');
    w.__db.bank_transactions_staging.length = 0;
    w.__db.transactions = w.__db.transactions.filter(t => t.payee !== 'Premietest');
    w.document.getElementById('bank-recon-list-prive').innerHTML = '';
  }

  // --- Geldautomaat (v3.83): een opname of storting is een overschrijving met de contantrekening ---
  {
    const accs = [{ id: 1, name: 'Betaal', scope: 'prive', type: 'checking' }, { id: 2, name: 'Spaar', scope: 'prive', type: 'savings' },
      { id: 3, name: 'Contant', scope: 'prive', type: 'cash' }, { id: 4, name: 'Zaak', scope: 'zakelijk', type: 'checking' }];
    const automaat = 'Geldmaat Voorbeeldstraat 6>PLAATS28.11.2026 16U25 KV002 000000 MCC:6011      NLNEDERLAND';
    const rij = (acc, amount, payee, raw_description) => ({ id: 'g', account_id: acc, date: '2026-11-28', amount, payee, raw_description });
    const vind = (r, aliases, list) => w.suggestTransferAccount(r, aliases || [], list || accs);
    const kas = s => !!s && s.accountId === 3 && s.source === 'cash';
    check('Geldautomaat: een opname stelt de contantrekening voor', kas(vind(rij(1, -300, null, automaat))));
    check('Geldautomaat: een storting ook', kas(vind(rij(1, 120, null, automaat))));
    check('Geldautomaat: herkend aan "Geldmaat" of aan de code MCC:6011', kas(vind(rij(1, -50, 'GELDMAAT 1234', ''))) && kas(vind(rij(1, -50, null, 'ATM Example Street>LONDON MCC:6011 GBR'))));
    check('Geldautomaat: een gewone winkel of "Geldmaatje" niet', !vind(rij(1, -50, null, 'Supermarkt 0123 >PLAATS MCC:5411')) && !vind(rij(1, -50, null, 'Geldmaatje BV')));
    check('Geldautomaat: geen gok zonder kas in dezelfde scope', !vind(rij(4, -100, null, automaat)));
    check('Geldautomaat: bij twee contantrekeningen kiest de app niet', !vind(rij(1, -100, null, automaat), [], accs.concat([{ id: 5, name: 'Kleingeld', scope: 'prive', type: 'cash' }])));
    const regel = { id: 1, pattern: 'Geldmaat Voorbeeldstraat', alias: 'x', transfer_account_id: 2, transfer_for_account_id: 1 };
    const metRegel = vind(rij(1, -300, null, automaat), [regel]);
    check('Geldautomaat: een geleerde regel gaat voor', !!metRegel && metRegel.accountId === 2 && metRegel.source === 'rule', JSON.stringify(metRegel));

    w.__db.accounts.push({ id: 9100, name: 'Contant', type: 'cash', scope: 'prive', bank: null, starting_balance: 0 });
    const regelsVoor = (w.__db.payee_aliases || []).length;
    const txVoor = w.__db.transactions.map(t => t.id);
    w.__db.bank_transactions_staging.push({ id: 'geld-1', account_id: 1, date: raw.todayStr, amount: -80, payee: null, raw_description: automaat, processed_at: null });
    await w.loadStagingList('prive');
    await wait(300);
    const kaart = w.document.querySelector('#bank-recon-list-prive .recon-item');
    const kies = kaart && kaart.querySelector('.recon-transfer-select');
    const label = kaart && kaart.querySelector('.recon-transfer-learn-label');
    check('Geldautomaat: de kaart toont meteen "Overschrijving naar" met Contant gekozen', !!kies && kies.value === '9100' && kaart.querySelector('.recon-transfer').style.display === 'block' && /Overschrijving naar/.test(kaart.textContent), kies ? kies.value : 'geen kaart');
    check('Geldautomaat: bij Contant valt er niets te onthouden', !!label && label.style.display === 'none');
    if (kies && label) {
      const zet = v => { kies.value = v; kies.dispatchEvent(new w.Event('change', { bubbles: true })); };
      zet('2');
      const zichtbaar = label.style.display !== 'none';
      zet('9100');
      check('Geldautomaat: bij een andere rekening verschijnt "Onthoud" en verdwijnt weer bij Contant', zichtbaar && label.style.display === 'none');
      click(kaart.querySelector('.recon-transfer-btn'));
      await wait(900);
      const nieuw = w.__db.transactions.filter(t => !txVoor.includes(t.id));
      check('Geldautomaat: Boek maakt de overschrijving en leert geen regel per automaat', nieuw.length === 2 && nieuw.some(t => t.account_id === 9100 && Number(t.amount) === 80) && (w.__db.payee_aliases || []).length === regelsVoor,
        `${nieuw.length} boekingen, ${(w.__db.payee_aliases || []).length - regelsVoor} nieuwe regels`);
    }
    w.__db.bank_transactions_staging.length = 0;
    w.__db.transactions = w.__db.transactions.filter(t => txVoor.includes(t.id));
    w.__db.accounts = w.__db.accounts.filter(a => a.id !== 9100);
    w.document.getElementById('bank-recon-list-prive').innerHTML = '';
    w.eval('invalidateLedger()');
  }

  // --- Dubbelcontrole bij een nieuwe transactie (v3.82): dezelfde boeking staat al op een andere rekening ---
  {
    const accs = [{ id: 1, name: 'Betaal', scope: 'prive' }, { id: 2, name: 'Visa', scope: 'prive' }, { id: 3, name: 'Zaak', scope: 'zakelijk' }];
    const t = (id, acc, payee, amount, date, extra) => Object.assign({ id, account_id: acc, payee, amount, date, link_type: null }, extra || {});
    const vind = (nieuw, rijen) => w.findDuplicateTxn(Object.assign({ account_id: 2, payee: 'iTunes', amount: -10.99, date: '2026-11-03' }, nieuw), rijen, accs);
    check('Dubbelcontrole: zelfde naam en bedrag op een andere rekening wordt gevonden', (vind({}, [t(10, 1, 'iTunes', -10.99, '2026-11-04')]) || {}).id === 10);
    check('Dubbelcontrole: dezelfde rekening telt niet', vind({}, [t(10, 2, 'iTunes', -10.99, '2026-11-03')]) === null);
    check('Dubbelcontrole: ander bedrag, andere naam of meer dan 5 dagen verschil telt niet',
      vind({}, [t(10, 1, 'iTunes', -9.99, '2026-11-03')]) === null && vind({}, [t(10, 1, 'Bioscoop', -10.99, '2026-11-03')]) === null && vind({}, [t(10, 1, 'iTunes', -10.99, '2026-11-09')]) === null && !!vind({}, [t(10, 1, 'iTunes', -10.99, '2026-11-08')]));
    check('Dubbelcontrole: andere scope, overschrijving en lege naam tellen niet',
      vind({ account_id: 3 }, [t(10, 1, 'iTunes', -10.99, '2026-11-03')]) === null && vind({}, [t(10, 1, 'iTunes', -10.99, '2026-11-03', { link_type: 'transfer' })]) === null && vind({ payee: '' }, [t(10, 1, '', -10.99, '2026-11-03')]) === null);
    check('Dubbelcontrole: de beste treffer wint (dichtstbij in tijd)', (vind({}, [t(10, 1, 'iTunes Store', -10.99, '2026-11-07'), t(11, 1, 'iTunes Store', -10.99, '2026-11-04')]) || {}).id === 11);

    // Via het formulier: eerst een vraag, "nee" slaat niets op, "ja" slaat wel op.
    const vandaag = w.eval('toLocalISODate(new Date())');
    w.__db.transactions.push({ id: 99001, account_id: 1, category_id: 4, payee: 'Pizzeria', amount: -17.5, date: vandaag, cleared: true, link_type: null });
    const aantal = () => w.__db.transactions.filter(x => x.payee === 'Pizzeria').length;
    const vragen = [];
    const origineleConfirm = w.confirm;
    let antwoord = false;
    w.confirm = tekst => { vragen.push(tekst); return antwoord; };
    await w.openTxnDetail(null);
    $('txn-detail-account').value = '2'; $('txn-detail-account').dispatchEvent(new w.Event('change', { bubbles: true }));
    $('txn-detail-payee').value = 'Pizzeria'; $('txn-detail-amount').value = '17.5';
    await wait(300);
    click($('txn-detail-save-btn')); await wait(800);
    check('Dubbelcontrole formulier: bij een dubbele boeking komt eerst een vraag met de andere rekening', vragen.length === 1 && vragen[0].includes('Betaal') && vragen[0].includes('Pizzeria'), vragen[0]);
    check('Dubbelcontrole formulier: "nee" slaat niets op', aantal() === 1);
    antwoord = true;
    click($('txn-detail-save-btn')); await wait(1200);
    check('Dubbelcontrole formulier: "ja" slaat hem toch op', aantal() === 2 && vragen.length === 2, aantal() + ' / ' + vragen.length);
    // Zonder gelijkende boeking geen vraag.
    await w.openTxnDetail(null);
    $('txn-detail-payee').value = 'Heel iets anders'; $('txn-detail-amount').value = '3.21';
    await wait(300);
    click($('txn-detail-save-btn')); await wait(1200);
    check('Dubbelcontrole formulier: een gewone nieuwe transactie krijgt geen vraag', vragen.length === 2);
    w.confirm = origineleConfirm;
    w.__db.transactions = w.__db.transactions.filter(x => x.payee !== 'Pizzeria' && x.payee !== 'Heel iets anders');
  }

  // --- Bankkoppelingen: tot wanneer geldt een koppeling, en welke bank is verlopen (v3.77) ---
  {
    check('Koppeling: de naam krijgt de bank erbij, tenzij die er al in staat',
      w.bankAccountLabel({ name: 'Rabo', bank: 'rabobank' }) === 'Rabobank · Rabo' && w.bankAccountLabel({ name: 'Mijn Rabobank', bank: 'rabobank' }) === 'Mijn Rabobank' && w.bankAccountLabel({ name: 'Kas', bank: null }) === 'Kas');
    const accs = [
      { name: 'Rabo', bank: 'rabobank', enable_banking_account_uid: 'a', consent_valid_until: '2026-11-07T10:00:00Z' },
      { name: 'ASN Betaal', bank: 'asn', enable_banking_account_uid: 'b', consent_valid_until: '2026-10-29T10:00:00Z' },
      { name: 'Spaar', bank: 'asn', enable_banking_account_uid: null, consent_valid_until: '2026-10-30T10:00:00Z' },
      { name: 'Oud', bank: 'abnamro', closed: true, enable_banking_account_uid: 'c', consent_valid_until: '2026-10-30T10:00:00Z' },
      { name: 'Later', bank: 'abnamro', enable_banking_account_uid: 'd', consent_valid_until: '2026-11-08T10:00:00Z' }
    ];
    const wr = w.bankExpiryWarnings(accs, '2026-10-31');
    check('Koppeling: waarschuwt vanaf een week en zet de verlopen koppeling bovenaan (niet gekoppeld, gesloten en later: niet)',
      wr.length === 2 && wr[0].label === 'ASN Bank · ASN Betaal' && wr[0].days === -2 && wr[1].label === 'Rabobank · Rabo' && wr[1].days === 7, JSON.stringify(wr));

    // Integratie: banner, Beheer-lijst en de melding bij een verlopen koppeling met de bank erbij.
    const rek = w.__db.accounts.find(a => a.id === 1), oud = { ...rek };
    const over4 = new Date(Date.now() + 4 * 86400000).toISOString();
    Object.assign(rek, { bank: 'rabobank', name: 'Rabo', enable_banking_account_uid: 'u1', consent_valid_until: over4 });
    await w.updateBankLinkStatus();
    check('Koppeling: de banner op het Budget-scherm noemt bank en dagen', $('bank-expiry-banner').innerText.includes('Rabobank · Rabo') && $('bank-expiry-banner').innerText.includes('over 4 dagen'), $('bank-expiry-banner').innerText);
    check('Koppeling: Beheer › Rekeningen toont tot wanneer de koppeling geldt', $('bank-expiry-list').innerText.includes('Rabobank · Rabo: verloopt over 4 dagen'), $('bank-expiry-list').innerText);
    w.eval("Object.defineProperty(sb, 'functions', { configurable: true, value: { invoke: async () => ({ data: { results: [{ account_id: 1, status: 'consent_expired' }] }, error: null }) } })");
    await w.refreshBankReconciliation('prive');
    await wait(300);
    check('Koppeling: de melding bij een verlopen koppeling noemt de bank', $('bank-recon-status-prive').textContent.includes('De koppeling van Rabobank · Rabo is verlopen'), $('bank-recon-status-prive').textContent);
    w.eval("Object.defineProperty(sb, 'functions', { configurable: true, value: { invoke: async () => ({ data: { results: [] }, error: null }) } })");
    Object.assign(rek, oud);
    delete rek.enable_banking_account_uid; delete rek.consent_valid_until;
    await w.updateBankLinkStatus();
    check('Koppeling: zonder koppelingen verdwijnt de banner', $('bank-expiry-banner').innerText.trim() === '');
  }

  // --- v3.86: Aankopen is geen eigen tab meer maar een onderdeel van Beheer ---
  {
    check('Aankopen: geen eigen knop in de navigatie', !w.document.querySelector('nav button[data-tab="possessions"]'));
    click(w.document.querySelector('nav button[data-tab="beheer"]')); await wait(400);
    click($('beheer-aankopen-btn')); await wait(200);
    const lijst = $('possessions-list');
    check('Aankopen: staat onder Beheer en is zichtbaar na het kiezen', lijst.closest('#tab-beheer') !== null && lijst.closest('.ie-column').classList.contains('mobile-active'));
    click(w.document.querySelector('[data-ie-tabs="beheer"] .ie-tab-btn[data-ie-type="rekeningen"]'));
    click(w.document.querySelector('nav button[data-tab="budget"]'));
  }

  // --- Meer dan 1000 transacties (PostgREST-limiet) ---
  let id = 50000;
  for (let i = 0; i < 2200; i++) w.__db.transactions.push({ id: id++, account_id: 1, category_id: 4, payee: 'x', amount: -1, date: raw.monthStr.slice(0, 8) + '01', cleared: true, notitie: null, link_type: null, linked_transaction_id: null });
  w.document.querySelector('nav button[data-tab="budget"]').click();
  w.eval('invalidateLedger()'); // de rijen hierboven zijn rechtstreeks in de nagebootste database gezet
  await w.loadBudget();
  check('Alle transacties worden opgehaald, ook boven de 1000', g('budgetRaw').txns.length >= 2200, g('budgetRaw').txns.length);
  // --- Dashboard: gemeenschappelijke testgegevens met de native app (golden/budget-golden.json) ---
  // Staat als laatste: de database en de klok van het iframe worden hier vervangen door de gemeenschappelijke gegevens.
  {
    const gold = await (await fetch('golden/budget-golden.json?' + Date.now())).json();
    const inv = gold.invoer, dv = gold.verwacht.dashboard;
    window.installMockSupabase(g('sb'), { accounts: inv.rekeningen, categories: inv.categorieen, budget_months: inv.begroting, transactions: inv.transacties,
      transaction_splits: inv.splitsingen, recurring_transactions: inv.herhalend, bank_transactions_staging: [] }, w);
    w.eval(`(function () { const Echt = Date; const vast = new Echt('${inv.vandaag}T12:00:00').getTime();
      window.Date = class extends Echt { constructor(...a) { if (a.length === 0) super(vast); else super(...a); } static now() { return vast; } }; })()`);
    w.eval('invalidateLedger()');
    await w.loadDashboard();
    await w.updateMoneyAge();
    const nu = w.eval('({ maanden: dashAllMonths, inkomsten: dashMonthlyIncome, uitgaven: dashMonthlyExpense, totals: dashCatMonthTotals, leeftijden: dashAgesPerMonth })');
    const gelijkM = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].every(k => near(a[k] || 0, b[k] || 0));
    check('Golden dashboard: maanden', JSON.stringify(nu.maanden) === JSON.stringify(dv.maanden), JSON.stringify(nu.maanden));
    check('Golden dashboard: inkomsten en uitgaven per maand', gelijkM(nu.inkomsten, dv.inkomsten) && gelijkM(nu.uitgaven, dv.uitgaven));
    check('Golden dashboard: totalen per categorie per maand', [...new Set([...Object.keys(nu.totals), ...Object.keys(dv.categorieTotalen)])].every(k => gelijkM(nu.totals[k] || {}, dv.categorieTotalen[k] || {})));
    check('Golden dashboard: gemiddelde per categorie (incl. gespreid door de maand)', Object.keys(dv.gemiddelde).every(k => near(w.dashCategoryAverage(k), dv.gemiddelde[k])));
    check('Golden dashboard: Geldleeftijd per maand en nu', JSON.stringify(nu.leeftijden) === JSON.stringify(dv.geldleeftijdPerMaand) && parseInt($('header-money-age').textContent) === dv.geldleeftijdNu, `${JSON.stringify(nu.leeftijden)} / ${$('header-money-age').textContent}`);
    // v3.78: aanwijsbubbel in de grafieken
    {
      const aanwijzen = (el, x = 120, y = 300) => el.dispatchEvent(new w.MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: y }));
      const bubbel = () => w.document.querySelector('.chart-tip');
      const zichtbaar = () => !!bubbel() && bubbel().style.display === 'block';
      const hit = sel => w.document.querySelector(sel + ' [data-tip]');
      const alle = sel => w.document.querySelectorAll(sel + ' [data-tip]').length;
      const maanden = nu.maanden.length;
      check('Grafieken: geldleeftijd en inkomsten/uitgaven hebben een aanwijsvlak per maand', alle('#dash-money-age-list') === maanden && alle('#dash-monthly-saldo-list') === maanden, `${alle('#dash-money-age-list')}/${alle('#dash-monthly-saldo-list')}/${maanden}`);
      const h = hit('#dash-monthly-saldo-list');
      aanwijzen(h);
      const tekst = zichtbaar() ? bubbel().innerText : '';
      check('Grafieken: wijzen toont maand, inkomsten, uitgaven en saldo', /\d{4}/.test(tekst) && ['Inkomsten', 'Uitgaven', 'Saldo'].every(t => tekst.includes(t)) && tekst.includes('€'), tekst.replace(/\n/g, ' / '));
      const staaf = h.getAttribute('data-tip').split('|');
      const uit = nu.uitgaven[Object.keys(nu.uitgaven).sort()[0]];
      check('Grafieken: het bedrag in de bubbel komt uit dezelfde gegevens als de grafiek', staaf[0] === w.tipMaand(nu.maanden[0]) && staaf[2] === 'Uitgaven ' + w.formatEuro(Math.abs(uit || 0)), staaf.join(' / '));
      aanwijzen(w.document.body, 5, 5);
      check('Grafieken: buiten een grafiek verdwijnt de bubbel weer', !zichtbaar());
      aanwijzen(hit('#dash-money-age-list'));
      check('Grafieken: geldleeftijd noemt de dagen', zichtbaar() && /Geldleeftijd \d+ dag|Nog geen gegevens/.test(bubbel().innerText), bubbel() && bubbel().innerText);
      const rest = ['#dz-spaar-chart', '#dz-verdeling-body'].filter(sel => w.document.querySelector(sel));
      check('Grafieken: spaarquote en verdeling hebben aanwijsvlakken waar ze getoond worden', rest.every(sel => alle(sel) > 0), rest.join(','));
      const lijnen = w.document.querySelectorAll('#dash-inzichten svg.dash-chart .chart-hit').length;
      check('Grafieken: de inzichten (saldo, vooruitblik, begroot/besteed) hebben aanwijsvlakken', lijnen > 12, lijnen);
      aanwijzen(w.document.body, 5, 5);
    }
  }

  // --- OVpay: elke rit heeft een eenmalige code vooraan; één regel op "www.ovpay" herkent ze allemaal (verzonnen codes) ---
  {
    const regel = [{ id: 9, pattern: 'www.ovpay', alias: 'Openbaar Vervoer', category_id: 13, transfer_account_id: null, transfer_for_account_id: null }];
    const rit = code => ({ id: code, account_id: 1, date: '2026-10-16', amount: -2.31, payee: null, raw_description: `${code}    >www.ovpay 16.10.2026 14U17 KV001 PT3142AA MCC:4111                      NLNEDERLAND` });
    check('OVpay: één regel op www.ovpay herkent ritten met verschillende codes', ['NLOVAAAAAAAAAAAAA1', 'NLOVBBBBBBBBBBBBB2'].every(c => { const a = w.matchPayeeAlias(rit(c), regel); return a && a.category_id === 13; }));
    check('OVpay: een andere naam met alleen dezelfde beginletters past niet', !w.matchPayeeAlias({ id: 'x', payee: null, raw_description: 'Kaartverkoop >www.ovpayments.example 17.10.2026' }, regel));
  }

  // --- v3.84: "Alleen rood" mag nooit budgetten verbergen zonder weg terug ---
  {
    const bewaard = JSON.parse(JSON.stringify(w.__db.budget_months));
    click(w.document.querySelector('nav button[data-tab="budget"]'));
    await w.loadBudget(); await wait(600);
    const lijst = soort => $('budget-groups-' + soort);
    const groepen = soort => [...lijst(soort).querySelectorAll('[data-budget-toggle], .cat-row')].length;
    const filterKnop = () => w.document.querySelector('[data-attn="red"]');
    // Vul in één lijst elk rood budget ruim aan, zoals de gebruiker dat doet met het filter aan.
    const vulAan = async soort => {
      for (let n = 0; n < 10; n++) {
        const dek = lijst(soort).querySelector('[data-cover]');
        if (!dek) return;
        const veld = lijst(soort).querySelector(`input.assign[data-cat="${dek.dataset.cover}"]`);
        veld.value = String(Number(veld.value) + 5000);
        veld.dispatchEvent(new w.Event('change', { bubbles: true }));
        await wait(700);
      }
    };
    await vulAan('reservation'); // eerdere tests laten ook een reservering rood achter; hier begint alleen Uitgaven rood
    const alles = { uitgaven: groepen('expense'), reserveringen: groepen('reservation') };
    check('Alleen rood: uitgangspunt is rood in Uitgaven en niet in Reserveringen', !!lijst('expense').querySelector('.red-badge, [data-cover]') && !lijst('reservation').querySelector('.red-badge, [data-cover]'));
    click(filterKnop()); await wait(300);
    const leeg = lijst('reservation');
    check('Alleen rood: een lijst zonder rood legt dat uit en heeft de knop Alles tonen', leeg.innerText.includes('Niets rood in deze lijst') && !!leeg.querySelector('[data-show-all]'), leeg.innerText);
    const snap = w.cacheSnapshotGet('budget_' + g('budgetRaw').monthStr);
    check('Alleen rood: een gefilterde lijst komt niet in de offline-kopie', !!snap && !snap.data.reservationHTML.includes('Niets rood'));
    const toon = lijst('reservation').querySelector('[data-show-all]');
    if (toon) click(toon);
    await wait(300);
    check('Alleen rood: Alles tonen zet het filter uit en toont alles weer', !g('budgetOnlyRed') && groepen('reservation') === alles.reserveringen && groepen('expense') >= alles.uitgaven);
    if (!g('budgetOnlyRed')) click(filterKnop());
    await wait(300);
    await vulAan('expense');
    check('Alleen rood: na het laatste rode budget staat het filter uit en is de knop weg', !g('budgetOnlyRed') && !filterKnop(), g('budgetOnlyRed'));
    const namen = soort => lijst(soort).innerText;
    check('Alleen rood: daarna staan alle budgetten er meteen weer', !namen('expense').includes('Niets rood') && !namen('reservation').includes('Niets rood') && groepen('reservation') === alles.reserveringen && lijst('expense').querySelectorAll('[data-budget-toggle]').length > 0,
      namen('expense').slice(0, 80));
    w.__db.budget_months.length = 0;
    bewaard.forEach(r => w.__db.budget_months.push(r));
    w.eval('budgetOnlyRed = false');
    await w.loadBudget(); await wait(600);
  }

  // --- v3.85: Nationale-Nederlanden als extra bank (naam, logo, koppelknop en status) ---
  {
    const opties = w.bankSelectOptions('nn');
    check('NN: staat in de keuzelijst bij een rekening', opties.includes('value="nn" selected>Nationale-Nederlanden<'), opties.slice(0, 120));
    check('NN: heeft een eigen logo', w.bankLogoHtml('nn').includes('data:image/png;base64,') && w.bankLogoHtml('nn').includes('alt="Nationale-Nederlanden"'));
    check('NN: de naam krijgt de bank erbij', w.bankAccountLabel({ name: 'Betaal', bank: 'nn' }) === 'Nationale-Nederlanden · Betaal');

    let gevraagd = null;
    w.__nnVraag = (naam, o) => { gevraagd = { naam, bank: o && o.body && o.body.bank }; };
    w.eval("Object.defineProperty(sb, 'functions', { configurable: true, value: { invoke: async (n, o) => { window.__nnVraag(n, o); return { data: { error: 'testfout' }, error: null }; } } })");
    click($('bank-auth-nn-btn'));
    await wait(300);
    check('NN: de knop start de koppeling met bank "nn"', !!gevraagd && gevraagd.naam === 'bank-auth-start' && gevraagd.bank === 'nn', JSON.stringify(gevraagd));
    check('NN: een fout bij het starten staat bij de privé-koppelingen', $('bankkoppeling-status-prive').textContent.includes('testfout'), $('bankkoppeling-status-prive').textContent);
    $('bankkoppeling-status-prive').textContent = '';
    w.eval("Object.defineProperty(sb, 'functions', { configurable: true, value: { invoke: async () => ({ data: { results: [] }, error: null }) } })");

    const rek = w.__db.accounts.find(a => a.id === 1), oud = { ...rek };
    Object.assign(rek, { bank: 'nn', enable_banking_account_uid: 'nn-1' });
    await w.updateBankLinkStatus();
    const merk = soort => w.document.querySelector('.bank-link-indicator[data-bank="' + soort + '"]').textContent.trim();
    check('NN: een gekoppelde rekening toont het koppelteken bij de NN-knop', merk('nn') === '🔗', merk('nn'));
    Object.assign(rek, oud);
    delete rek.enable_banking_account_uid;
    await w.updateBankLinkStatus();
    check('NN: zonder koppeling is het teken weer weg', merk('nn') === '', merk('nn'));
  }

  return results;
};

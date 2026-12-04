// What is true at each checkpoint of each recording (tests/fixtures/record.mjs), turned into
// thousands of spoken sentences by the template families. Every fact here was checked against
// the fixture apps by hand: the corpus is only as good as its answers.

import { numberCases, textCases, stateCases, seeCases, countCases, pageCases, changeCases, requestCases, messageCases, pointingCases } from './templates.js';
import { WIRE_CASES, WIRE_APPS } from './wire-facts.js';

const DISABLED = { yes: ['disabled', 'greyed out', 'not clickable'], no: ['enabled', 'clickable'] };
const ENABLED = { yes: ['enabled', 'clickable'], no: ['disabled', 'greyed out'] };
const CHECKED = { yes: ['checked', 'ticked', 'selected'], no: ['unchecked', 'unticked'] };
const UNCHECKED = { yes: ['unchecked', 'unticked'], no: ['checked', 'ticked', 'selected'] };
const ON = { yes: ['on', 'turned on', 'switched on', 'checked'], no: ['off', 'turned off', 'switched off'] };
const OFF = { yes: ['off', 'turned off', 'switched off'], no: ['on', 'turned on', 'switched on', 'checked'] };
const SELECTED = { yes: ['selected', 'active'], no: [] };
const UNSELECTED = { yes: [], no: ['selected', 'active'] };
const EXPANDED = { yes: ['expanded', 'open'], no: ['collapsed', 'closed'] };
const COLLAPSED = { yes: ['collapsed', 'closed'], no: ['expanded', 'open'] };
const EMPTY = { yes: ['empty', 'blank'], no: ['filled in'] };
const FILLED = { yes: ['filled in'], no: ['empty', 'blank'] };

const at = (app, mark, ...lists) => lists.flat().map((c) => ({ app, at: mark, ...c }));
const state = (L, set) => stateCases({ L, ...set });

// ---------------------------------------------------------------------------
// admin.html: a users table
// ---------------------------------------------------------------------------

const admin = [
  ...at('admin', 'loaded',
    numberCases({ L: ['total users', 'total users count', 'total number of users'], n: 12, w: 13 }),
    numberCases({ L: ['active today', 'active today count'], n: 7, w: 9 }),
    numberCases({ L: ['revenue', 'total revenue'], n: 12450.5, v: ['12450.50', '12,450.50', '12450.5', '12,450.50 rupees', '₹12,450.50'], w: 12000, wv: ['12000', '12,000', '12450'] }),
    numberCases({ L: ['conversion', 'conversion rate'], n: 3.2, v: ['3.2', '3.2%', '3.2 percent'], w: 4.1, wv: ['4.1', '4.1%'] }),
    numberCases({ L: ['notification count', 'notifications'], n: 3, w: 5 }),
    textCases({ L: ['heading', 'page heading', 'main heading'], t: ['Users'], u: ['Customers'] }),
    textCases({ L: ['page indicator'], t: ['Page 1 of 3', 'page one of three'], u: ['Page 2 of 3'] }),
    textCases({ L: ['role of Bilal Khan', "Bilal Khan's role"], t: ['Editor'], u: ['Admin'] }),
    textCases({ L: ['status of Chitra Iyer', "Chitra Iyer's status"], t: ['Suspended'], u: ['Active'] }),
    textCases({ L: ['first user', 'first row'], t: ['Asha Rao'], u: ['Bilal Khan'], only: ['should be', 'should say', 'is', 'I expect to be'] }),
    textCases({ L: ['second user'], t: ['Bilal Khan'], u: ['Asha Rao'], only: ['should be', 'is'] }),
    textCases({ L: ['last user', 'last row'], t: ['Esha Gupta'], u: ['Dev Patel'], only: ['should be', 'should say'] }),
    textCases({ L: ['role filter', 'role dropdown'], t: ['All roles'], u: ['Admin'], only: ['should say', 'should be', 'should show', 'should be set to', 'is'] }),
    state(['previous button'], DISABLED),
    state(['next button'], ENABLED),
    state(['export csv button', 'export button', 'export csv'], DISABLED),
    state(['add user button', 'add user'], ENABLED),
    state(['all tab'], SELECTED),
    state(['active tab'], UNSELECTED),
    state(['suspended tab'], UNSELECTED),
    state(['show inactive switch', 'show inactive toggle', 'show inactive'], OFF),
    state(['advanced filters', 'advanced filters section'], COLLAPSED),
    state(['search field', 'search box', 'search users field'], EMPTY),
    countCases({ N: ['users', 'rows', 'user rows'], c: 5, w: 6, C: ['table', 'users table'], total: false }),
    seeCases({ yes: ['Bilal Khan', 'Esha Gupta', 'Dev Patel', 'the add user button', 'the search box', 'showing 1 to 5 of 12', 'page 1 of 3'],
      no: ['Lalit Jain', 'Jai Singh', 'Gita Nair', 'a dialog', 'an error message', 'showing 6 to 10 of 12', 'no users match your filters', 'the only admins checkbox'] }),
    pageCases({ on: ['admin', 'users'], off: ['settings', 'login', 'tasks'], title: 'Users - Ledger Admin', titleWord: 'Ledger', wrongTitle: 'Settings' }),
    messageCases({ kind: 'none', outcome: false })),

  ...at('admin', 'point-revenue', pointingCases({ yes: ['be 12,450.50', 'say 12,450.50', 'show 12450.50', 'be more than 12000'], no: ['be 12000', 'say 12,000', 'be less than 12000'] })),
  ...at('admin', 'point-export', pointingCases({ yes: ['be disabled', 'be greyed out', 'say export csv', 'not be clickable'], no: ['be enabled', 'be clickable', 'say import csv'] })),
  ...at('admin', 'point-status-chitra', pointingCases({ yes: ['say suspended', 'be suspended', 'show suspended', 'not say active'], no: ['say active', 'be invited', 'not say suspended'] })),
  ...at('admin', 'point-next', pointingCases({ yes: ['be enabled', 'be clickable', 'say next'], no: ['be disabled', 'say previous'] })),

  ...at('admin', 'page2',
    textCases({ L: ['page indicator'], t: ['Page 2 of 3'], u: ['Page 1 of 3'] }),
    state(['previous button'], ENABLED),
    state(['next button'], ENABLED),
    textCases({ L: ['first user', 'first row'], t: ['Farhan Ali'], u: ['Asha Rao'], only: ['should be', 'should say', 'is'] }),
    countCases({ N: ['users', 'rows'], c: 5, w: 4, total: false }),
    seeCases({ yes: ['Gita Nair', 'Jai Singh', 'showing 6 to 10 of 12', 'page 2 of 3'], no: ['Bilal Khan', 'Lalit Jain', 'showing 1 to 5 of 12', 'page 1 of 3'] }),
    pageCases({ on: ['admin'], off: ['settings'], moved: false })),

  ...at('admin', 'page1-again',
    textCases({ L: ['page indicator'], t: ['Page 1 of 3'], u: ['Page 2 of 3'], only: ['should say', 'should be', 'says'] }),
    state(['previous button'], DISABLED)),

  ...at('admin', 'search-sha',
    countCases({ N: ['users', 'rows'], c: 3, w: 5, C: ['table'], total: false }),
    state(['next button'], DISABLED),
    state(['search field', 'search box'], FILLED),
    textCases({ L: ['search field', 'search box'], t: ['sha'], u: ['xyz'], only: ['should say', 'should contain', 'should be', 'should have the text'] }),
    textCases({ L: ['page indicator'], t: ['Page 1 of 1'], u: ['Page 1 of 3'], only: ['should say', 'should be'] }),
    seeCases({ yes: ['Esha Gupta', 'Isha Roy', 'showing 1 to 3 of 3'], no: ['Bilal Khan', 'Dev Patel', 'no users match your filters'] })),

  ...at('admin', 'search-none',
    countCases({ N: ['users', 'rows'], c: 0, w: 2, total: false }),
    seeCases({ yes: ['no users match your filters', 'showing 0 of 0'], no: ['Esha Gupta', 'Bilal Khan'] })),

  ...at('admin', 'role-admin',
    countCases({ N: ['users', 'rows'], c: 3, w: 7, total: false }),
    textCases({ L: ['role filter', 'role dropdown'], t: ['Admin'], u: ['Editor'], only: ['should say', 'should be', 'should show', 'should be set to', 'is'] }),
    seeCases({ yes: ['Farhan Ali', 'Lalit Jain'], no: ['Bilal Khan', 'Dev Patel'] })),

  ...at('admin', 'tab-suspended',
    countCases({ N: ['users', 'rows'], c: 2, w: 3, total: false }),
    state(['suspended tab'], SELECTED),
    state(['all tab'], UNSELECTED),
    seeCases({ yes: ['Chitra Iyer', 'Hari Menon'], no: ['Dev Patel', 'Bilal Khan'] })),

  ...at('admin', 'sorted-desc',
    textCases({ L: ['first user', 'first row'], t: ['Lalit Jain'], u: ['Asha Rao'], only: ['should be', 'should say', 'is'] }),
    seeCases({ yes: ['Kavya Das', 'Jai Singh'], no: ['Bilal Khan', 'Dev Patel'] })),

  ...at('admin', 'confirm-open',
    seeCases({ yes: ['a dialog', 'a confirmation dialog', 'delete Bilal Khan', 'this cannot be undone', 'the cancel button'], no: ['delete Lalit Jain', 'an error message', 'user deleted'] }),
    textCases({ L: ['dialog'], t: ['Delete Bilal Khan'], u: ['Delete Lalit Jain'], only: ['should say', 'should contain', 'says'] })),

  ...at('admin', 'deleted',
    numberCases({ L: ['total users'], n: 11, w: 12 }),
    changeCases({ L: ['total users', 'total users count'], from: 12, to: 11 }),
    messageCases({ kind: 'success', text: 'user deleted', wrongText: 'user added', subject: ['delete', 'deletion'] }),
    requestCases({ R: ['users', 'delete'], status: 200, wrong: 500 }),
    seeCases({ yes: ['showing 1 to 5 of 11', 'Dev Patel'], no: ['Bilal Khan', 'a dialog', 'showing 1 to 5 of 12'] })),

  ...at('admin', 'switch-on', state(['show inactive switch', 'show inactive toggle', 'show inactive'], ON)),
  ...at('admin', 'advanced-open',
    state(['advanced filters', 'advanced filters section'], EXPANDED),
    state(['only admins checkbox', 'only admins'], UNCHECKED),
    seeCases({ yes: ['the only admins checkbox', 'only admins'], no: ['a dialog'] })),
  ...at('admin', 'only-admins-checked', state(['only admins checkbox', 'only admins'], CHECKED)),
  ...at('admin', 'menu-open', seeCases({ yes: ['Profile', 'Sign out', 'the profile option'], no: ['a dialog'] })),

  ...at('admin', 'delete-failed',
    numberCases({ L: ['total users'], n: 11, w: 10 }),
    changeCases({ L: ['total users'], from: 11, to: 11 }),
    messageCases({ kind: 'error', text: 'could not delete user', wrongText: 'user deleted', subject: ['delete', 'deletion'] }),
    requestCases({ R: ['users', 'delete'], status: 500, wrong: 200 }),
    seeCases({ yes: ['Hari Menon', 'page 2 of 3'], no: ['Bilal Khan', 'a dialog'] }))
];

// ---------------------------------------------------------------------------
// login.html: a sign-in form
// ---------------------------------------------------------------------------

const login = [
  ...at('login', 'loaded',
    textCases({ L: ['heading', 'page heading'], t: ['Sign in to Ledger'], u: ['Log in to Ledger'] }),
    state(['sign in button', 'sign in'], DISABLED),
    state(['email field', 'email address field', 'email'], EMPTY),
    state(['password field', 'password'], EMPTY),
    state(['remember me checkbox', 'remember me'], UNCHECKED),
    seeCases({ yes: ['the forgot password link', 'the create account link', 'the email field', 'forgot password', 'the sign in button'], no: ['an error', 'an error message', 'invalid email or password', 'welcome back'] }),
    pageCases({ on: ['login', 'sign in'], off: ['welcome', 'dashboard'], title: 'Sign in - Ledger', titleWord: 'Sign in', wrongTitle: 'Welcome' }),
    messageCases({ kind: 'none', outcome: false })),

  ...at('login', 'point-submit', pointingCases({ yes: ['be disabled', 'say sign in', 'be greyed out'], no: ['be enabled', 'say sign up', 'be clickable'] })),

  ...at('login', 'bad-email',
    messageCases({ kind: 'error', text: 'enter a valid email address', wrongText: 'email is required', outcome: false }),
    state(['sign in button'], DISABLED),
    state(['email field'], { yes: ['invalid'], no: ['valid'] }),
    state(['email field'], FILLED)),

  ...at('login', 'filled',
    state(['sign in button', 'sign in'], ENABLED),
    state(['password field'], FILLED),
    textCases({ L: ['email field'], t: ['asha@ledger.test'], u: ['ravi@ledger.test'], only: ['should say', 'should contain', 'should be', 'should have the text'] }),
    seeCases({ yes: ['the sign in button'], no: ['an error', 'enter a valid email address'] })),

  ...at('login', 'shown', seeCases({ yes: ['hide password'], no: ['show password'] })),

  ...at('login', 'remembered',
    state(['remember me checkbox', 'remember me'], CHECKED),
    seeCases({ yes: ['show password'], no: ['hide password'] })),

  ...at('login', 'rejected',
    messageCases({ kind: 'error', text: 'invalid email or password', wrongText: 'account locked', subject: ['login', 'sign in'] }),
    requestCases({ R: ['login'], status: 401, wrong: 200 }),
    state(['password field'], EMPTY),
    state(['sign in button'], DISABLED),
    seeCases({ yes: ['2 attempts left', 'two attempts left'], no: ['3 attempts left', 'welcome back'] }),
    pageCases({ on: ['login', 'sign in'], off: ['welcome'], moved: false })),

  ...at('login', 'welcome',
    textCases({ L: ['heading', 'page heading'], t: ['Welcome back, Asha', 'welcome back Asha'], u: ['Welcome back, Ravi'] }),
    numberCases({ L: ['unread notifications', 'unread count'], n: 3, w: 4 }),
    seeCases({ yes: ['welcome back', 'the sign out button', 'you have 3 unread notifications'], no: ['invalid email or password', 'the email field', 'an error'] }),
    pageCases({ on: ['welcome'], off: ['login', 'settings'], moved: true, title: 'Welcome - Ledger', titleWord: 'Welcome', wrongTitle: 'Sign in' })),

  ...at('login', 'signed-out',
    textCases({ L: ['heading'], t: ['Sign in to Ledger'], u: ['Welcome back, Asha'], only: ['should say', 'should be', 'says'] }),
    state(['email field'], EMPTY),
    pageCases({ on: ['login'], off: ['welcome'], moved: true }))
];

// ---------------------------------------------------------------------------
// tasks.html: a task list
// ---------------------------------------------------------------------------

const tasks = [
  ...at('tasks', 'loaded',
    countCases({ N: ['tasks'], c: 3, w: 4, C: ['list', 'task list'] }),
    numberCases({ L: ['items left', 'items left count'], n: 2, w: 3 }),
    state(['buy milk checkbox', 'buy milk'], CHECKED),
    state(['call plumber checkbox', 'call plumber'], UNCHECKED),
    state(['all filter', 'all button'], SELECTED),
    state(['active filter'], UNSELECTED),
    state(['new task field', 'new task'], EMPTY),
    textCases({ L: ['first task'], t: ['Write report'], u: ['Buy milk'], only: ['should be', 'should say', 'is', 'I expect to be'] }),
    textCases({ L: ['last task'], t: ['Buy milk'], u: ['Write report'], only: ['should be', 'should say'] }),
    textCases({ L: ['character count', 'counter'], t: ['0/40'], u: ['5/40'], only: ['should say', 'should be', 'should show'] }),
    seeCases({ yes: ['Buy milk', 'Call plumber', 'the clear completed button', '2 items left'], no: ['Water plants', 'an error', 'nothing here yet', '3 items left'] }),
    pageCases({ on: ['tasks'], off: ['settings'], title: 'Tasks', titleWord: 'Tasks', wrongTitle: 'Settings' })),

  ...at('tasks', 'point-first-task', pointingCases({ yes: ['say write report', 'be write report'], no: ['say buy milk', 'be call plumber'] })),
  ...at('tasks', 'point-items-left', pointingCases({ yes: ['be 2', 'say 2 items left', 'show 2'], no: ['be 3', 'say 3 items left'] })),

  ...at('tasks', 'typed',
    textCases({ L: ['new task field', 'new task'], t: ['Water plants'], u: ['Water garden'], only: ['should say', 'should contain', 'should be', 'should have the text'] }),
    textCases({ L: ['character count', 'counter'], t: ['12/40'], u: ['0/40'], only: ['should say', 'should be', 'should show'] })),

  ...at('tasks', 'added',
    countCases({ N: ['tasks'], c: 4, w: 3 }),
    numberCases({ L: ['items left'], n: 3, w: 2 }),
    changeCases({ L: ['items left', 'items left count'], from: 2, to: 3 }),
    state(['new task field'], EMPTY),
    textCases({ L: ['first task'], t: ['Water plants'], u: ['Write report'], only: ['should be', 'should say', 'is'] }),
    seeCases({ yes: ['Water plants', '3 items left'], no: ['an error', '2 items left'] })),

  ...at('tasks', 'sorted-az',
    textCases({ L: ['first task'], t: ['Buy milk'], u: ['Water plants'], only: ['should be', 'should say', 'is'] }),
    textCases({ L: ['last task'], t: ['Write report'], u: ['Buy milk'], only: ['should be', 'should say'] }),
    textCases({ L: ['sort dropdown', 'sort'], t: ['A to Z'], u: ['Newest first'], only: ['should say', 'should be', 'should show', 'should be set to'] })),

  ...at('tasks', 'empty-error',
    messageCases({ kind: 'error', text: 'task cannot be empty', wrongText: 'task added', outcome: false }),
    countCases({ N: ['tasks'], c: 4, w: 5 })),

  ...at('tasks', 'checked',
    numberCases({ L: ['items left'], n: 2, w: 3 }),
    changeCases({ L: ['items left'], from: 3, to: 2 }),
    state(['call plumber checkbox', 'call plumber'], CHECKED),
    seeCases({ yes: ['2 items left'], no: ['an error', 'task cannot be empty'] })),

  ...at('tasks', 'active-filter',
    countCases({ N: ['tasks'], c: 2, w: 4 }),
    state(['active filter'], SELECTED),
    state(['all filter'], UNSELECTED),
    seeCases({ yes: ['Water plants', 'Write report'], no: ['Buy milk', 'Call plumber'] })),

  ...at('tasks', 'completed-filter',
    countCases({ N: ['tasks'], c: 2, w: 4 }),
    state(['completed filter'], SELECTED),
    seeCases({ yes: ['Buy milk', 'Call plumber'], no: ['Water plants', 'Write report'] })),

  ...at('tasks', 'cleared',
    countCases({ N: ['tasks'], c: 0, w: 2 }),
    numberCases({ L: ['items left'], n: 2, w: 0 }),
    seeCases({ yes: ['nothing here yet'], no: ['the clear completed button', 'Buy milk', 'Call plumber'] })),

  ...at('tasks', 'all-again',
    countCases({ N: ['tasks'], c: 2, w: 3 }),
    state(['all filter'], SELECTED)),

  ...at('tasks', 'deleted',
    countCases({ N: ['tasks'], c: 1, w: 2 }),
    numberCases({ L: ['items left'], n: 1, w: 2 }),
    changeCases({ L: ['items left'], from: 2, to: 1 }),
    seeCases({ yes: ['Water plants', '1 item left'], no: ['Write report', '2 items left'] }))
];

// ---------------------------------------------------------------------------
// settings.html: a form with every kind of control
// ---------------------------------------------------------------------------

const settings = [
  ...at('settings', 'loaded',
    textCases({ L: ['display name', 'display name field'], t: ['Asha Rao'], u: ['Asha R'] }),
    textCases({ L: ['bio', 'bio field'], t: ['Chai first.', 'chai first'], u: ['Tea first'], only: ['should say', 'should be', 'should contain', 'says'] }),
    textCases({ L: ['language', 'language dropdown', 'selected language'], t: ['English'], u: ['Hindi'] }),
    textCases({ L: ['current plan', 'plan name'], t: ['Pro'], u: ['Free'], only: ['should say', 'should be', 'is', 'should show', 'I expect to be'] }),
    numberCases({ L: ['volume', 'volume slider'], n: 60, w: 50 }),
    numberCases({ L: ['price', 'plan price'], n: 499, v: ['499', '499 rupees', '₹499'], w: 599 }),
    state(['display name field', 'display name'], { yes: ['required', 'mandatory'], no: ['optional'] }),
    state(['email field'], { yes: ['read only', 'readonly', 'not editable'], no: ['editable'] }),
    state(['light theme', 'light option'], SELECTED),
    state(['dark theme', 'dark option'], UNSELECTED),
    state(['email notifications', 'email notifications switch', 'email notifications toggle'], ON),
    state(['sms notifications', 'sms notifications switch'], OFF),
    state(['weekly newsletter checkbox', 'weekly newsletter', 'newsletter checkbox'], DISABLED),
    state(['save changes button', 'save button', 'save changes'], DISABLED),
    state(['reset button'], ENABLED),
    state(['delete account button'], ENABLED),
    seeCases({ yes: ['the manage billing link', 'the delete account button', 'last saved never', 'renews on 12 Jan 2027'], no: ['unsaved changes', 'a dialog', 'an error', 'last saved just now', 'settings saved'] }),
    pageCases({ on: ['settings'], off: ['admin', 'login'], title: 'Settings - Ledger', titleWord: 'Settings', wrongTitle: 'Users' })),

  ...at('settings', 'point-price', pointingCases({ yes: ['be 499', 'say 499 per month', 'show 499'], no: ['be 599', 'say 599 per month'] })),
  ...at('settings', 'point-save', pointingCases({ yes: ['be disabled', 'say save changes'], no: ['be enabled', 'say discard changes'] })),

  ...at('settings', 'dirty',
    textCases({ L: ['language', 'language dropdown'], t: ['Hindi'], u: ['English'] }),
    state(['save changes button', 'save button'], ENABLED),
    seeCases({ yes: ['unsaved changes'], no: ['settings saved', 'an error'] })),

  ...at('settings', 'dark',
    state(['dark theme', 'dark option'], SELECTED),
    state(['light theme', 'light option'], UNSELECTED)),

  ...at('settings', 'sms-on', state(['sms notifications', 'sms notifications switch'], ON)),
  ...at('settings', 'volume-80', numberCases({ L: ['volume'], n: 80, w: 60 })),

  ...at('settings', 'save-failed',
    messageCases({ kind: 'error', text: 'display name is required', wrongText: 'email is required', subject: ['save'] }),
    requestCases({ R: ['settings'], status: 422, wrong: 200 }),
    state(['display name field'], EMPTY),
    state(['display name field'], { yes: ['invalid'], no: ['valid'] }),
    seeCases({ yes: ['last saved never', 'unsaved changes'], no: ['settings saved', 'last saved just now'] })),

  ...at('settings', 'saved',
    messageCases({ kind: 'success', text: 'settings saved', wrongText: 'settings discarded', subject: ['save'] }),
    requestCases({ R: ['settings'], status: 200, wrong: 422 }),
    state(['save changes button', 'save button'], DISABLED),
    textCases({ L: ['display name', 'display name field'], t: ['Asha R'], u: ['Asha Rao'], only: ['should say', 'should be', 'is'] }),
    seeCases({ yes: ['last saved just now', 'settings saved'], no: ['unsaved changes', 'last saved never', 'display name is required'] })),

  ...at('settings', 'delete-dialog',
    seeCases({ yes: ['a dialog', 'a confirmation dialog', 'delete your account', 'this cannot be undone'], no: ['an error', 'last saved never'] }),
    state(['delete forever button', 'delete forever'], DISABLED)),

  ...at('settings', 'delete-armed', state(['delete forever button', 'delete forever'], ENABLED)),
  ...at('settings', 'dialog-closed', seeCases({ yes: ['the delete account button'], no: ['a dialog', 'delete your account', 'the delete forever button'] }))
];

// ---------------------------------------------------------------------------
// The demo shop (the released build, with its bugs)
// ---------------------------------------------------------------------------

const shop = [
  ...at('shop', 'loaded',
    numberCases({ L: ['cart count', 'cart badge'], n: 0, w: 1 }),
    countCases({ N: ['products'], c: 6, w: 5 }),
    numberCases({ L: ['price of masala chai', 'masala chai price'], n: 150, v: ['150', '150 rupees', '₹150'], w: 180 }),
    state(['search field', 'search box'], EMPTY),
    seeCases({ yes: ['Masala Chai', 'Filter Coffee', 'the cart button'], no: ['an error', 'a dialog', 'order placed'] })),
  ...at('shop', 'point-badge', pointingCases({ yes: ['be 0', 'say 0', 'show zero'], no: ['be 1', 'say 2'] })),
  ...at('shop', 'two-chai',
    numberCases({ L: ['cart count', 'cart badge'], n: 1, w: 2 }),
    changeCases({ L: ['cart count'], from: 1, to: 1 })),
  ...at('shop', 'three-items', numberCases({ L: ['cart count'], n: 2, w: 3 })),
  ...at('shop', 'cart',
    numberCases({ L: ['total', 'cart total'], n: 390, v: ['390', '390 rupees', '₹390'], w: 400 }),
    numberCases({ L: ['subtotal'], n: 390, w: 300 }),
    numberCases({ L: ['quantity of masala chai', 'masala chai quantity'], n: 2, w: 1 }),
    countCases({ N: ['items'], c: 2, w: 3, C: ['cart'] }),
    pageCases({ on: ['cart'], off: ['checkout', 'menu'], moved: true })),
  ...at('shop', 'coupon',
    numberCases({ L: ['total', 'cart total'], n: 380, w: 351 }),
    numberCases({ L: ['discount'], n: 10, w: 39 }),
    changeCases({ L: ['total', 'cart total'], from: 390, to: 380 }),
    seeCases({ yes: ['10% off your order applied', '10 percent off'], no: ['invalid coupon', 'an error'] })),
  ...at('shop', 'checkout',
    state(['place order button', 'place order'], ENABLED),
    state(['full name field', 'name field'], EMPTY),
    pageCases({ on: ['checkout'], off: ['cart', 'orders'], moved: true })),
  ...at('shop', 'order-rejected',
    messageCases({ kind: 'success', text: 'order placed', wrongText: 'order failed', outcome: false }),
    requestCases({ R: ['orders'], status: 422, wrong: 201 }))
];

// Pages (recorded in a browser) and services (recorded on the wire: see wire-facts.js).
export const PAGE_CASES = [...admin, ...login, ...tasks, ...settings, ...shop];
export const CASES = [...PAGE_CASES, ...WIRE_CASES];
export const APPS = ['admin', 'login', 'tasks', 'settings', 'shop', ...WIRE_APPS];

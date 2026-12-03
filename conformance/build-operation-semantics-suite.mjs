#!/usr/bin/env node
// Builds operation-semantics.conformance.json, the conformance suite of docs/OPERATION_SEMANTICS.md (§13), and
// checks it: every model parses with the metamodels' parser, every rule of §2 to §8 and every code of §10 is
// covered, every operation of the orders model runs end to end in an accepted step. Each model that parses is
// written into the suite with its parsed form, so that the runner needs no parser.
//
//   node conformance/build-operation-semantics-suite.mjs            build, check, write
//   node conformance/build-operation-semantics-suite.mjs --no-parse build and check coverage, skip the parser
//
// The parser is the metamodels repository's, checked out beside this one (../metamodels, or $SPECY_METAMODELS):
// src/langium/specy-domain/out/cli/index.js. Edit this script, not the JSON.
import { writeFileSync, readFileSync, mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { givenGeneration } from './operation-semantics-given.mjs';

// this folder (conformance/) and the repository above it
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const metamodels = process.env.SPECY_METAMODELS ?? resolve(root, '../metamodels');
const parserCli = join(metamodels, 'src/langium/specy-domain/out/cli/index.js');
const parse = !process.argv.includes('--no-parse');

// ---------------------------------------------------------------------------
// Identities, references, values
// ---------------------------------------------------------------------------

// a uuid from a short hexadecimal tag; anything else would not be a uuid and every command naming it is malformed
const id = tag => {
    if (!/^[0-9a-f]{1,12}$/.test(tag)) throw new Error(`id(${JSON.stringify(tag)}): a tag is 1 to 12 lower-case hexadecimal digits`);
    return `00000000-0000-4000-8000-${tag.padStart(12, '0')}`;
};
const ref = (entity, tag, context) => ({ $ref: entity, id: typeof tag === 'number' ? tag : id(tag), ...(context ? { $context: context } : {}) });
const key = (entity, tag, context) => `${context ? `${context}.` : ''}${entity}:${typeof tag === 'number' ? tag : tag.startsWith('?') ? tag : id(tag)}`;
const money = (amount, currency = 'EUR') => ({ amount, currency });
// an operation as the executability report names it: Owner."Label"
const op = (owner, label) => `${owner}."${label}"`;
const bin = (tag, status, lid) => ({ $entity: 'Bin', $id: id(tag), status, lid });
const rack = (tag, ...bins) => ({ $entity: 'Rack', $id: id(tag), label: `rack ${tag}`, closed: false, bins });
const T0 = '2026-03-02T09:00:00Z';
const at = hhmm => `2026-03-02T${hhmm}:00Z`;
const A1 = { street: '1 Market Street', city: 'Springfield', zipCode: '12345', country: 'US' };

// ---------------------------------------------------------------------------
// The orders model's individuals (operation-semantics.orders.domain)
// ---------------------------------------------------------------------------

const ctxOf = shop => (shop ? 'Ordering' : undefined);
const withCtx = (o, shop) => (shop ? { ...o, $context: 'Ordering' } : o);

const customer = (tag, status, name, shop) =>
    withCtx({ $entity: 'Customer', $id: id(tag), name, status, birthDate: null, shippingAddress: null, createdAt: '2026-01-05T10:00:00Z' }, shop);
const product = (tag, name, price, available, stockQuantity, shop) =>
    withCtx({ $entity: 'Product', $id: id(tag), name, description: null, price: money(price), tags: null, rating: null, available, stockQuantity }, shop);
const line = (tag, productTag, quantity, unit, shop) => ({
    $entity: 'OrderLine',
    $id: id(tag),
    ...(shop ? { $context: 'Ordering' } : {}),
    quantity,
    productPrice: money(unit),
    total: money(unit * quantity),
    product: ref('Product', productTag, ctxOf(shop)),
});
const stamps = {
    draft: {},
    confirmed: { confirmedAt: at('08:30') },
    shipped: { confirmedAt: at('08:30'), shippedAt: at('08:45') },
    delivered: { confirmedAt: at('08:30'), shippedAt: at('08:45'), deliveredAt: at('08:50') },
    cancelled: { cancelledAt: at('08:40') },
};
const order = (tag, status, lines, opts = {}) => {
    const total = lines.reduce((s, l) => s + l.total.amount, 0);
    return withCtx(
        {
            $entity: 'Order',
            $id: id(tag),
            status,
            totalAmount: money(opts.total ?? total),
            shippingAddress: A1,
            estimatedDelivery: null,
            requiredDeliveryBy: null,
            placedAt: at('08:00'),
            confirmedAt: null,
            shippedAt: null,
            deliveredAt: null,
            cancelledAt: null,
            createdAt: at('08:00'),
            ...stamps[status],
            customer: ref('Customer', opts.customer ?? 'c1', ctxOf(opts.shop)),
            lines,
            ...(opts.extra ?? {}),
        },
        opts.shop,
    );
};
const payment = (tag, orderTag, status, opts = {}) =>
    withCtx(
        {
            $entity: 'Payment',
            $id: id(tag),
            amount: money(opts.amount ?? 200),
            method: opts.method ?? 'creditCard',
            status,
            processedAt: at('08:10'),
            failureReason: null,
            createdAt: at('08:10'),
            order: ref('Order', orderTag, ctxOf(opts.shop)),
        },
        opts.shop,
    );
const lineRequest = (productTag, quantity, unit, currency = 'EUR') => ({ productId: id(productTag), quantity, productPrice: money(unit, currency), total: money(unit * quantity, currency) });

const L1 = () => line('f1', 'a1', 2, 100);
const ordersBase = [customer('c1', 'active', 'Customer One'), customer('c2', 'suspended', 'Customer Two'), customer('c3', 'closed', 'Customer Three'), product('a1', 'Desk lamp', 100, true, 10), product('a2', 'Wall clock', 30, false, 5)];
const storefrontCopy = (tag, name, available, stockQuantity) => ({ $entity: 'Product', $context: 'Storefront', $id: id(tag), name, available, stockQuantity });
const shopBase = [
    customer('c1', 'active', 'Customer One', true),
    customer('c2', 'suspended', 'Customer Two', true),
    customer('c3', 'closed', 'Customer Three', true),
    product('a1', 'Desk lamp', 100, true, 10, true),
    product('a2', 'Wall clock', 30, false, 5, true),
    storefrontCopy('a1', 'Desk lamp', true, 10),
    storefrontCopy('a2', 'Wall clock', false, 5),
];

// ---------------------------------------------------------------------------
// Inline models
// ---------------------------------------------------------------------------

const TICKETS = `module Support {
    enum TicketStatus {
        open
        closed
        escalated
    }

    entity Ticket {
        identity id : uuid
        fields {
            title : string
            status : TicketStatus default("open")
            resolution : string optional
        }
        operations {
            "Open a ticket" on OpenTicket {
                unsafe
                creates Ticket { title = openTicket.title }
                emits TicketOpened { ticketId = Ticket.id }
            }
            "Close a ticket" on CloseTicket {
                unsafe
                resolves Ticket from closeTicket.ticketId
                precondition hasResolution { closeTicket.resolution is defined } rejects "A ticket is closed with its resolution"%RAISING%
                sets Ticket { resolution = closeTicket.resolution }
                emits TicketClosed { ticketId = Ticket.id }
            }
            "Escalate a ticket" on EscalateTicket {
                unsafe
                resolves Ticket from escalateTicket.ticketId
                emits TicketEscalated { ticketId = Ticket.id }
            }
        }
        states {
            machine TicketLifecycle {
                state open
                final closed
                final escalated
                [*] --> open on "Open a ticket"
                open --> closed on "Close a ticket"
                open --> escalated on "Escalate a ticket"
            }
        }
    }

    command OpenTicket { identity commandId : uuid fields { title : string } }
    command CloseTicket { identity ticketId : uuid fields { resolution : string optional } }
    command EscalateTicket { identity ticketId : uuid fields { } }

    event TicketOpened { about Ticket caused-by OpenTicket fields { ticketId : uuid } }
    event TicketClosed { about Ticket caused-by CloseTicket fields { ticketId : uuid } }
    event TicketEscalated { about Ticket caused-by EscalateTicket fields { ticketId : uuid } }

    error event TicketNotClosed :: "A ticket could not be closed" {
        about Ticket
        caused-by CloseTicket
        fields {
            ticketId : uuid
            reason : string
            failedAt : datetime
        }
    }

    reaction EscalateOnTicketNotClosed :: "Escalate a ticket that could not be closed" {
        triggered-by TicketNotClosed
        effects EscalateTicket
    }
}
`;

const COUNTERS = `module Counting {
    entity Counter {
        identity number : int
        fields {
            label : string
            value : int default(0)
            a : int default(0)
            b : int default(0)
            ratio : decimal default(0)
            seal : string optional immutable
        }
        operations {
            "Create a counter" on CreateCounter {
                unsafe
                creates Counter { label = createCounter.label }
                emits CounterCreated { number = Counter.number }
            }
            "Increment" on Increment {
                unsafe
                idempotent
                resolves Counter from increment.counterNumber
                postcondition byTwo { state_after.value = state_before.value + 2 }
                sets Counter { value = value + 1 }
                emits Incremented { number = Counter.number }
                returns Counter.value
            }
            "Swap" on Swap {
                unsafe
                resolves Counter from swap.counterNumber
                sets Counter {
                    a = b
                    b = a
                }
                sets Counter { value = a }
                emits Swapped { number = Counter.number }
            }
            "Divide" on Divide {
                unsafe
                resolves Counter from divide.counterNumber
                sets Counter { ratio = value / 3 }
                emits Divided { number = Counter.number }
            }
            "Seal" on SealCounter {
                unsafe
                resolves Counter from sealCounter.counterNumber
                sets Counter { seal = sealCounter.seal }
                emits Sealed { number = Counter.number }
            }
        }
    }

    command CreateCounter { identity commandId : uuid fields { label : string } }
    command Increment { identity commandId : uuid fields { counterNumber : int } }
    command Swap { identity commandId : uuid fields { counterNumber : int } }
    command Divide { identity commandId : uuid fields { counterNumber : int } }
    command SealCounter { identity commandId : uuid fields { counterNumber : int seal : string } }

    event CounterCreated { about Counter caused-by CreateCounter fields { number : int } }
    event Incremented { about Counter caused-by Increment fields { number : int } }
    event Swapped { about Counter caused-by Swap fields { number : int } }
    event Divided { about Counter caused-by Divide fields { number : int } }
    event Sealed { about Counter caused-by SealCounter fields { number : int } }
}
`;

const ACCOUNTS = `module Banking {
    value Amount {
        fields {
            value : decimal min(0)
            currency : string default("EUR")
        }
        operations {
            add(other: Amount) : Amount {
                precondition sameCurrency { currency = other.currency } rejects "Cannot add amounts in different currencies"
                returns Amount(value = value + other.value, currency = currency)
            }
        }
    }

    enum AccountStatus {
        open
        frozen
    }

    entity Account {
        identity id : uuid
        fields {
            owner : string
            balance : Amount
            overdraft : int default(0)
            status : AccountStatus default("open")
            note : string optional
        }
        operations {
            "Open an account" on OpenAccount {
                unsafe
                precondition oneAccountPerOwner { count(AccountRepository.findByOwner(openAccount.owner)) = 0 } rejects "An owner holds one account"
                creates Account {
                    owner = openAccount.owner
                    balance = Amount(value = 0)
                }
                emits AccountOpened { accountId = Account.id }
            }
            "Deposit" on Deposit {
                unsafe
                resolves Account from command.accountId
                sets Account { balance = balance.add(deposit.amount) }
                emits Deposited { accountId = Account.id }
            }
            "Withdraw" on Withdraw {
                unsafe
                resolves Account from withdraw.accountId
                precondition enoughFunds { balance.value >= command.amount.value } rejects "Not enough funds"
                sets Account { balance = Amount(value = balance.value - withdraw.amount.value, currency = balance.currency) }
                Ledger.RecordEntry(accountId = Account.id, amount = withdraw.amount.value)
                emits Withdrawn { accountId = Account.id }
            }
            "Freeze" on FreezeAccount {
                unsafe
                resolves Account from freezeAccount.accountId
                emits Frozen { accountId = Account.id }
            }
            "Settle" on SettleAccount {
                unsafe
                resolves Account from settleAccount.accountId
                emits SettlementStarted { accountId = Account.id }
                Account.freezeNow()
                emits Settled { accountId = Account.id }
            }
            freezeNow() {
                unsafe
                emits FrozenNow { accountId = Account.id }
            }
            "Cascade" on Cascade {
                unsafe
                resolves Account from cascade.accountId
                Account.cascadeOnce()
                emits Cascaded { accountId = Account.id }
            }
            cascadeOnce() {
                unsafe
                sets Account { overdraft = overdraft + 1 }
                Account.cascadeOnce()
            }
            "Thank the client" on ThankClient {
                unsafe
                resolves Account from thankClient.accountId
                emits Thanked { accountId = Account.id }
            }
            "Remind" on RemindAccount {
                unsafe
                resolves Account from remindAccount.accountId
                emits Reminded { accountId = Account.id }
            }
        }
        states {
            machine AccountLifecycle {
                state open
                state frozen
                [*] --> open on "Open an account"
                open --> frozen on "Freeze"
                open --> frozen on freezeNow
            }
        }
    }

    repository AccountRepository for Account {
        findByOwner(owner: string) : list<Account>
    }

    command OpenAccount { identity commandId : uuid fields { owner : string } }
    command Deposit { identity commandId : uuid fields { accountId : uuid amount : Amount } }
    command Withdraw { identity commandId : uuid fields { accountId : uuid amount : Amount } }
    command FreezeAccount { identity accountId : uuid fields { } }
    command SettleAccount { identity accountId : uuid fields { } }
    command Cascade { identity accountId : uuid fields { } }
    command ThankClient { identity commandId : uuid fields { accountId : uuid } }
    command RemindAccount { identity accountId : uuid fields { } }

    event AccountOpened { about Account caused-by OpenAccount fields { accountId : uuid } }
    event Deposited { about Account caused-by Deposit fields { accountId : uuid } }
    event Withdrawn { about Account caused-by Withdraw fields { accountId : uuid } }
    event Frozen { about Account caused-by FreezeAccount fields { accountId : uuid } }
    event SettlementStarted { about Account caused-by SettleAccount fields { accountId : uuid } }
    event Settled { about Account caused-by SettleAccount fields { accountId : uuid } }
    event FrozenNow { about Account fields { accountId : uuid } }
    event Cascaded { about Account caused-by Cascade fields { accountId : uuid } }
    event Thanked { about Account caused-by ThankClient fields { accountId : uuid } }
    event Reminded { about Account caused-by RemindAccount fields { accountId : uuid } }

    reaction ThankVipClients :: "Thank a client who deposits" {
        triggered-by Deposited
        guard { Account.note = "vip client" }
        effects ThankClient
    }

    temporal event MonthlyFee :: "The first of the month, for each open account" {
        about Account
        schedule "0 0 1 * *"
        guard { Account.status = open }
        fields { accountId : uuid }
    }

    temporal event ReminderDue :: "A day after a reminder" {
        about Account
        reference Reminded
        offset 1 days
        fields { accountId : uuid }
    }
}

module Ledger {
    entity LedgerEntry {
        identity id : uuid
        fields {
            accountId : uuid
            amount : decimal
        }
        operations {
            "Record an entry" on RecordEntry {
                unsafe
                creates LedgerEntry {
                    accountId = recordEntry.accountId
                    amount = recordEntry.amount
                }
                emits EntryRecorded { entryId = LedgerEntry.id }
            }
        }
    }

    command RecordEntry { identity commandId : uuid fields { accountId : uuid amount : decimal } }
    event EntryRecorded { about LedgerEntry caused-by RecordEntry fields { entryId : uuid } }
}
`;

const CALC = `module Calc {
    value Reading {
        fields {
            v : decimal optional
        }
    }

    value Money {
        fields {
            amount : decimal
            currency : string default("EUR")
        }
    }

    entity Thing {
        identity id : uuid
        fields {
            label : string optional
        }
    }

    domain service Calculator {
        operations {
            countPresent(rs: list<Reading>) : int { safe returns count(rs.v) }
            sizeOf(rs: list<Reading>) : int { safe returns size(rs) }
            anyHigh(rs: list<Reading>) : boolean { safe returns exists r in rs where r.v > 10 }
            allHigh(rs: list<Reading>) : boolean { safe returns every r in rs { r.v > 10 } }
            isMissing(r: Reading) : boolean { safe returns r.v = null }
            sameText(n: int, t: string) : boolean { safe returns n = t }
            isThing(t: Thing, i: uuid) : boolean { safe returns t = i }
            both(a: boolean, b: boolean) : boolean { safe returns a and b }
            either(a: boolean, b: boolean) : boolean { safe returns a or b }
            nextMonth(d: date) : date { safe returns d + 1 months }
            threeBusinessDays(d: date) : date { safe returns d + 3 businessDays }
            total(ms: list<Money>) : Money { safe returns sum(ms) }
            ratio(a: Money, b: Money) : decimal { safe returns a / b }
            perUnit(n: decimal, m: Money) : Money { safe returns n / m }
            double(m: Money) : Money { safe returns m * 2 }
            third(x: decimal) : decimal { safe returns x / 3 }
            blank(t: string) : boolean { safe returns isEmpty(t) }
            appendOne(xs: list<int>) : list<int> { safe returns append(xs, 1) }
        }
    }
}
`;

const WORKFLOW = `module Workflow {
    enum DocStatus {
        draft
        review
        approved
        rejected
        archived
    }

    enum Visibility {
        hidden
        shown
    }

    entity Doc {
        identity id : uuid
        fields {
            title : string
            status : DocStatus default("draft")
            visibility : Visibility default("hidden")
            score : int default(0)
        }
        operations {
            "Create a doc" on CreateDoc {
                unsafe
                creates Doc {
                    title = createDoc.title
                    status = review
                }
                emits DocCreated { docId = Doc.id }
            }
            "Submit" on SubmitDoc {
                unsafe
                resolves Doc from submitDoc.docId
                emits DocSubmitted { docId = Doc.id }
            }
            "Decide" on DecideDoc {
                unsafe
                resolves Doc from decideDoc.docId
                sets Doc { status = rejected }
                emits DocDecided { docId = Doc.id }
            }
            "Weigh" on WeighDoc {
                unsafe
                resolves Doc from weighDoc.docId
                emits DocWeighed { docId = Doc.id }
            }
            "Approve" on ApproveDoc {
                unsafe
                resolves Doc from approveDoc.docId
                emits DocApproved { docId = Doc.id }
            }
            "Publish" on PublishDoc {
                unsafe
                resolves Doc from publishDoc.docId
                emits DocPublished { docId = Doc.id }
            }
            "Touch" on TouchDoc {
                unsafe
                resolves Doc from touchDoc.docId
                sets Doc { status = archived }
                emits DocTouched { docId = Doc.id }
            }
        }
        states {
            machine DocLifecycle {
                state draft
                state review
                state approved
                state rejected
                final archived
                [*] --> draft on "Create a doc"
                draft --> review on "Submit"
                review --> approved on "Decide" {
                    precondition goodScore { score >= 5 } rejects "A doc needs a score of 5 to be approved"
                }
                review --> rejected on "Decide" {
                    precondition notTooGood { score < 8 } rejects "A doc with a score of 8 or more cannot be rejected"
                }
                review --> approved on "Weigh"
                review --> rejected on "Weigh"
                review --> approved on "Approve" {
                    precondition goodEnough { score >= 5 } rejects "A doc needs a score of 5 to be approved"
                }
                approved --> archived on "Publish"
                archived --> draft on "Submit"
            }
            machine DocVisibility {
                state hidden
                state shown
                [*] --> hidden on "Create a doc"
                hidden --> shown on "Publish"
            }
        }
    }

    entity Note {
        identity id : uuid
        fields {
            text : string
            status : DocStatus
        }
        operations {
            "Draft a note" on DraftNote {
                unsafe
                creates Note { text = draftNote.text }
                emits NoteDrafted { noteId = Note.id }
            }
            "Write a note" on WriteNote {
                unsafe
                creates Note {
                    text = writeNote.text
                    status = draft
                }
                emits NoteWritten { noteId = Note.id }
            }
        }
        states {
            machine NoteLifecycle {
                state draft
                [*] --> draft on "Draft a note"
            }
        }
    }

    command CreateDoc { identity commandId : uuid fields { title : string } }
    command SubmitDoc { identity docId : uuid fields { } }
    command DecideDoc { identity docId : uuid fields { } }
    command WeighDoc { identity docId : uuid fields { } }
    command ApproveDoc { identity docId : uuid fields { } }
    command PublishDoc { identity docId : uuid fields { } }
    command TouchDoc { identity docId : uuid fields { } }
    command DraftNote { identity commandId : uuid fields { text : string } }
    command WriteNote { identity commandId : uuid fields { text : string } }

    event DocCreated { about Doc caused-by CreateDoc fields { docId : uuid } }
    event DocSubmitted { about Doc caused-by SubmitDoc fields { docId : uuid } }
    event DocDecided { about Doc caused-by DecideDoc fields { docId : uuid } }
    event DocWeighed { about Doc caused-by WeighDoc fields { docId : uuid } }
    event DocApproved { about Doc caused-by ApproveDoc fields { docId : uuid } }
    event DocPublished { about Doc caused-by PublishDoc fields { docId : uuid } }
    event DocTouched { about Doc caused-by TouchDoc fields { docId : uuid } }
    event NoteDrafted { about Note caused-by DraftNote fields { noteId : uuid } }
    event NoteWritten { about Note caused-by WriteNote fields { noteId : uuid } }
}
`;

const LIBRARY = `module Lending {
    enum LoanStatus {
        active
        returned
    }

    value Slug {
        fields {
            value : string
        }
        invariants {
            short :: "A slug has at most 30 characters" {
                value.length <= 30
                enforcement rejection
            }
        }
    }

    entity Member {
        identity id : uuid
        duplicate detection { name = name and joinedOn = joinedOn }
        fields {
            name : string
            email : string unique
            joinedOn : date
        }
        operations {
            "Join the library" on JoinLibrary {
                unsafe
                creates Member {
                    name = joinLibrary.name
                    email = joinLibrary.email
                    joinedOn = today()
                }
                emits MemberJoined { memberId = Member.id }
            }
        }
    }

    entity Book {
        identity id : uuid
        fields {
            title : string
            dueBack : date optional future
        }
        operations {
            "Renew a book" on RenewBook {
                unsafe
                resolves Book from renewBook.bookId
                sets Book { dueBack = renewBook.dueBack }
                emits BookRenewed { bookId = Book.id }
            }
        }
    }

    aggregate Shelf {
        identity id : uuid
        fields {
            label : string
        }
        entities { Book }
        invariants {
            notTooFull :: "A shelf holds at most three books" {
                count(books) <= 3
                enforcement alert
            }
        }
    }

    entity Loan {
        identity id : uuid
        fields {
            status : LoanStatus default("active")
            returnedAt : datetime optional
            fee : decimal default(0)
        }
        references {
            member : Member 1..1
            book : Book 1..1
        }
        operations {
            "Lend a book" on LendBook {
                unsafe
                resolves Member from lendBook.memberId
                resolves Book from lendBook.bookId
                creates Loan {
                    member = Member
                    book = Book
                }
                emits BookLent { loanId = Loan.id }
            }
            "Return a book" on ReturnBook {
                unsafe
                resolves Loan from returnBook.loanId
                emits BookReturned { loanId = Loan.id }
            }
        }
        states {
            machine LoanLifecycle {
                state active
                final returned {
                    invariants {
                        returnedAtSet {
                            returnedAt is defined
                            enforcement rejection
                        }
                    }
                }
                [*] --> active on "Lend a book"
                active --> returned on "Return a book"
            }
        }
        invariants {
            memberNamed :: "A loan's member has a name" {
                Member.name is defined
                enforcement rejection
            }
            feeKnown :: "A loan's fee is known" {
                fee != null
                enforcement alert
            }
        }
    }

    command JoinLibrary { identity commandId : uuid fields { name : string email : string } }
    command RenewBook { identity bookId : uuid fields { dueBack : date } }
    command LendBook { identity commandId : uuid fields { memberId : uuid bookId : uuid } }
    command ReturnBook { identity loanId : uuid fields { } }

    event MemberJoined { about Member caused-by JoinLibrary fields { memberId : uuid } }
    event BookRenewed { about Book caused-by RenewBook fields { bookId : uuid } }
    event BookLent { about Loan caused-by LendBook fields { loanId : uuid } }
    event BookReturned { about Loan caused-by ReturnBook fields { loanId : uuid } }
}
`;

const FLOW = `module Flow {
    entity Job {
        identity id : uuid
        fields {
            label : string
            attempts : int default(0)
            owner : string optional
        }
        operations {
            "Start a job" on StartJob {
                unsafe
                creates Job { label = startJob.label }
                emits JobStarted
            }
            "Retry a job" on RetryJob {
                unsafe
                resolves Job from retryJob.jobId
                sets Job { attempts = attempts + 1 }
                emits JobRetried { jobId = Job.id }
            }
            "Assign a job" on AssignJob {
                unsafe
                resolves Job from assignJob.jobId
                sets Job { owner = assignJob.assignee }
                emits JobAssigned { jobId = Job.id }
            }
        }
    }

    command StartJob { identity commandId : uuid fields { label : string } }
    command RetryJob { identity commandId : uuid fields { jobId : uuid } }
    command AssignJob { identity commandId : uuid fields { jobId : uuid assignee : string } }

    event JobStarted {
        about Job
        caused-by StartJob
        fields {
            jobId : uuid
            label : string
            owner : string optional
            startedBy : string
        }
    }
    event JobRetried { about Job caused-by RetryJob fields { jobId : uuid } }
    event JobAssigned { about Job caused-by AssignJob fields { jobId : uuid } }

    reaction RetryForever :: "Retry a job that was retried" {
        triggered-by JobRetried
        effects RetryJob
    }

    reaction AssignOnStart :: "Assign a job that starts" {
        triggered-by JobStarted
        effects AssignJob
    }
}
`;

const CREDIT = `module Credit {
    enum ApplicationStatus {
        submitted
        approved
    }

    entity Application {
        identity id : uuid
        fields {
            applicant : string
            status : ApplicationStatus default("submitted")
        }
        operations {
            "Submit an application" on SubmitApplication {
                unsafe
                creates Application { applicant = submitApplication.applicant }
                emits ApplicationSubmitted { applicationId = Application.id }
            }
            "Approve an application" on ApproveApplication {
                unsafe
                resolves Application from approveApplication.applicationId
                precondition creditworthy { Scoring.isCreditworthy(Application.applicant) } rejects "The applicant is not creditworthy"
                emits ApplicationApproved { applicationId = Application.id }
            }
        }
        states {
            machine ApplicationLifecycle {
                state submitted
                final approved
                [*] --> submitted on "Submit an application"
                submitted --> approved on "Approve an application"
            }
        }
    }

    infrastructure service Scoring {
        operations {
            isCreditworthy(applicant: string) : boolean
        }
    }

    command SubmitApplication { identity commandId : uuid fields { applicant : string } }
    command ApproveApplication { identity applicationId : uuid fields { } }

    event ApplicationSubmitted { about Application caused-by SubmitApplication fields { applicationId : uuid } }
    event ApplicationApproved { about Application caused-by ApproveApplication fields { applicationId : uuid } }
}
`;

const LAB = `organization Lab :: "Conformance fixture: what cannot run" {
    context Core {
        module Main {
            enum GizmoStatus {
                fresh
                used
            }

            entity Widget {
                identity id : uuid
                fields {
                    name : string
                    size : int
                    tag : string
                }
                operations {
                    "Make a widget" on MakeWidget {
                        unsafe
                        creates Widget { name = makeWidget.name }
                        emits WidgetMade { widgetId = Widget.id }
                    }
                    "Clone a widget" on CloneWidget {
                        unsafe
                        precondition original { Widget.name is defined } rejects "A widget is cloned from a named one"
                        creates Widget {
                            name = cloneWidget.name
                            size = 1
                            tag = "cloned widget"
                        }
                        emits WidgetCloned { widgetId = Widget.id }
                    }
                    "Count widgets" on CountWidgets {
                        unsafe
                        resolves Widget from countWidgets.widgetId
                        precondition known { count(distinctThings) > 0 } rejects "Nothing to count"
                        emits WidgetsCounted { widgetId = Widget.id }
                    }
                    "Weigh a widget" on WeighWidget {
                        unsafe
                        resolves Widget from weighWidget.widgetId
                        sets Widget { size = weight(Widget.name) }
                        emits WidgetWeighed { widgetId = Widget.id }
                    }
                    "Link a widget" on LinkWidget {
                        unsafe
                        resolves Widget from linkWidget.widgetId
                        resolves Gizmo from Widget
                        emits WidgetLinked { widgetId = Widget.id }
                    }
                    "Paint a widget" on PaintWidget {
                        unsafe
                        resolves Widget from paintWidget.widgetId
                        Painter.paintIt(Widget.id)
                        emits WidgetPainted { widgetId = Widget.id }
                    }
                    "Copy a catalog item" on CopyItem {
                        unsafe
                        resolves CatalogItem from copyItem.itemId
                        sets CatalogItem { label = "copied item" }
                        emits ItemCopied { itemId = CatalogItem.id }
                    }
                    "Probe a widget" on ProbeWidget {
                        unsafe
                        resolves Widget from probeWidget.widgetId
                        sets Widget { size = Sensor.read(Widget.id) }
                        emits WidgetProbed { widgetId = Widget.id }
                    }
                    "Twice on a widget" on Twice {
                        unsafe
                        resolves Widget from twice.widgetId
                        emits TwiceOnWidget { widgetId = Widget.id }
                    }
                    peek() : int {
                        safe
                        sets Widget { size = 0 }
                        returns size
                    }
                }
            }

            entity Gizmo {
                identity id : uuid
                fields {
                    label : string
                    status : GizmoStatus default("fresh")
                }
                operations {
                    "Make a gizmo" on MakeGizmo {
                        unsafe
                        creates Gizmo { label = makeGizmo.label }
                        emits GizmoMade { gizmoId = Gizmo.id }
                    }
                    "Rename a gizmo" on RenameGizmo {
                        unsafe
                        sets Gizmo { label = renameGizmo.label }
                        emits GizmoRenamed { gizmoId = Gizmo.id }
                    }
                    "Twice on a gizmo" on Twice {
                        unsafe
                        emits TwiceOnGizmo { gizmoId = Gizmo.id }
                    }
                }
                states {
                    machine GizmoLifecycle {
                        state fresh
                        state used
                        [*] --> fresh on "Make a gizmo"
                        fresh --> used on "Make a gizmo"
                    }
                }
            }

            aggregate Box {
                identity id : uuid
                fields {
                    label : string
                }
                entities { Part }
                references {
                    left : Part 0..n
                    right : Part 0..n
                }
                operations {
                    "Fill a box" on FillBox {
                        unsafe
                        resolves Box from fillBox.boxId
                        creates Part { weight = 1 }
                        emits BoxFilled { boxId = Box.id }
                    }
                }
            }

            entity Part {
                identity id : uuid
                fields {
                    weight : int
                }
            }

            entity Code {
                identity value : string
                fields {
                    note : string optional
                }
                operations {
                    "Issue a code" on IssueCode {
                        unsafe
                        creates Code { note = "issued code" }
                        emits CodeIssued { code = Code.value }
                    }
                }
            }

            read-only entity CatalogItem {
                sourced-from Remote
                synced-via synchronous-query
                identity id : uuid
                fields {
                    label : string
                }
            }

            read-only entity Supplier {
                sourced-from Remote
                synced-via asynchronous-projection
                identity code : string
                fields {
                    name : string
                }
            }

            read-only entity Device {
                sourced-from Remote
                synced-via asynchronous-projection
                identity id : uuid
                fields {
                    label : string
                    color : string
                }
            }

            infrastructure service Sensor {
                operations {
                    read(id: uuid)
                }
            }

            command MakeWidget { identity commandId : uuid fields { name : string } }
            command CloneWidget { identity commandId : uuid fields { name : string } }
            command CountWidgets { identity widgetId : uuid fields { } }
            command WeighWidget { identity widgetId : uuid fields { } }
            command LinkWidget { identity widgetId : uuid fields { } }
            command PaintWidget { identity widgetId : uuid fields { } }
            command CopyItem { identity itemId : uuid fields { } }
            command ProbeWidget { identity widgetId : uuid fields { } }
            command Twice { identity widgetId : uuid fields { } }
            command MakeGizmo { identity commandId : uuid fields { label : string } }
            command RenameGizmo { identity commandId : uuid fields { label : string } }
            command FillBox { identity boxId : uuid fields { } }
            command IssueCode { identity commandId : uuid fields { } }
            command Unhandled { identity commandId : uuid fields { } }

            event WidgetMade { about Widget caused-by MakeWidget fields { widgetId : uuid } }
            event WidgetCloned { about Widget caused-by CloneWidget fields { widgetId : uuid } }
            event WidgetsCounted { about Widget caused-by CountWidgets fields { widgetId : uuid } }
            event WidgetWeighed { about Widget caused-by WeighWidget fields { widgetId : uuid } }
            event WidgetLinked { about Widget caused-by LinkWidget fields { widgetId : uuid } }
            event WidgetPainted { about Widget caused-by PaintWidget fields { widgetId : uuid } }
            event ItemCopied { about CatalogItem caused-by CopyItem fields { itemId : uuid } }
            event WidgetProbed { about Widget caused-by ProbeWidget fields { widgetId : uuid } }
            event TwiceOnWidget { about Widget fields { widgetId : uuid } }
            event TwiceOnGizmo { about Gizmo fields { gizmoId : uuid } }
            event GizmoMade { about Gizmo caused-by MakeGizmo fields { gizmoId : uuid } }
            event GizmoRenamed { about Gizmo caused-by RenameGizmo fields { gizmoId : uuid } }
            event BoxFilled { about Box caused-by FillBox fields { boxId : uuid } }
            event CodeIssued { about Code caused-by IssueCode fields { code : string } }

            error event WidgetNotMade :: "A widget could not be made" {
                about Widget
                caused-by MakeWidget
                fields { widgetId : uuid }
            }

            reaction OnWidgetMade :: "Do something nobody handles" {
                triggered-by WidgetMade
                effects Unhandled
            }
        }
    }

    context Remote {
        module Paint {
            domain service Painter {
                operations {
                    paintIt(id: uuid) {
                        unsafe
                    }
                }
            }

            entity CatalogItem {
                identity id : uuid
                fields {
                    label : string
                }
            }

            entity Device {
                identity id : uuid
                fields {
                    label : string
                }
            }
        }
    }
}
`;

const TRANSITION_EMITS = `module Review {
    enum PaperStatus {
        submitted
        accepted
        rejected
    }

    entity Paper {
        identity id : uuid
        fields {
            title : string
            score : int default(0)
            status : PaperStatus default("submitted")
        }
        operations {
            "Submit a paper" on SubmitPaper {
                unsafe
                creates Paper { title = submitPaper.title }
                emits PaperSubmitted { paperId = Paper.id }
            }
            "Decide on a paper" on DecidePaper {
                unsafe
                resolves Paper from decidePaper.paperId
                emits PaperDecided { paperId = Paper.id }
            }
        }
        states {
            machine PaperLifecycle {
                state submitted
                final accepted
                final rejected
                [*] --> submitted on "Submit a paper"
                submitted --> accepted on "Decide on a paper" {
                    precondition good { score >= 5 } rejects "A paper needs a score of 5"
                    emits PaperAccepted { paperId = Paper.id }
                }
                submitted --> rejected on "Decide on a paper" {
                    precondition weak { score < 5 } rejects "A paper with a score of 5 is not rejected"
                    emits PaperRejected { paperId = Paper.id }
                }
            }
        }
    }

    command SubmitPaper { identity commandId : uuid fields { title : string } }
    command DecidePaper { identity paperId : uuid fields { } }

    event PaperSubmitted { about Paper caused-by SubmitPaper fields { paperId : uuid } }
    event PaperDecided { about Paper caused-by DecidePaper fields { paperId : uuid } }
    event PaperAccepted { about Paper caused-by DecidePaper fields { paperId : uuid } }
    event PaperRejected { about Paper caused-by DecidePaper fields { paperId : uuid } }
}
`;

const MARKET = `organization Market :: "Conformance fixture: a projection with a field map" {
    context Catalog :: "Items and their prices" {
        map {
            upstream Shopfront : OHS
        }
        module Items {
            entity Item {
                identity id : uuid
                fields {
                    title : string
                    price : decimal
                }
                operations {
                    "Rename an item" on RenameItem {
                        unsafe
                        resolves Item from renameItem.itemId
                        sets Item { title = renameItem.title }
                        emits ItemRenamed { itemId = Item.id }
                    }
                }
            }

            command RenameItem { identity itemId : uuid fields { title : string } }
            event ItemRenamed { about Item caused-by RenameItem fields { itemId : uuid } }
        }
    }

    context Shopfront :: "What buyers see" {
        map {
            downstream Catalog : Conformist
        }
        module Listings {
            read-only entity Listing :: "An item as the shopfront lists it" {
                sourced-from Catalog.Item { heading = title }
                synced-via asynchronous-projection on change
                identity id : uuid
                fields {
                    heading : string
                    price : decimal
                }
            }
        }
    }
}
`;

const STORAGE = `module Storage {
    enum BinStatus {
        open
        closed
    }

    enum LidStatus {
        open
        closed
    }

    aggregate Rack {
        identity id : uuid
        fields {
            label : string
            closed : boolean default(false)
        }
        entities { Bin }
        operations {
            "Close a rack" on CloseRack {
                unsafe
                resolves Rack from closeRack.rackId
                precondition hasBins { size(bins) > 0 } rejects "A rack without bins cannot be closed"
                sets Rack { closed = true }
                emits RackClosed { rackId = Rack.id }
            }
            binCount() : int {
                safe
                returns size(bins)
            }
        }
    }

    entity Bin {
        identity id : uuid
        fields {
            status : BinStatus default("open")
            lid : LidStatus default("closed")
        }
        operations {
            "Close a bin" on CloseBin {
                unsafe
                resolves Bin from closeBin.binId
                sets Bin {
                    status = closed
                    lid = open
                }
                emits BinClosed {
                    binId = Bin.id
                    lid = open
                }
            }
        }
    }

    command CloseRack { identity rackId : uuid fields { } }
    command CloseBin { identity binId : uuid fields { } }

    event RackClosed { about Rack caused-by CloseRack fields { rackId : uuid } }
    event BinClosed { about Bin caused-by CloseBin fields { binId : uuid lid : LidStatus } }
}
`;

const CLAIMS = `module Claims {
    enum ClaimStatus {
        open
        settled
    }

    enum Verdict {
        pending
        approved
        rejected
    }

    entity Claim {
        identity id : uuid
        fields {
            holder : string
            status : ClaimStatus default("open")
        }
        operations {
            "Open a claim" on OpenClaim {
                unsafe
                creates Claim { holder = openClaim.holder }
                emits ClaimOpened { claimId = Claim.id }
            }
            "Settle a claim" on SettleClaim {
                unsafe
                resolves Claim from settleClaim.claimId
                resolves Assessment from Claim
                precondition approved { Assessment.verdict = approved } rejects "A claim is settled on an approved assessment"
                emits ClaimSettled { claimId = Claim.id }
            }
        }
        states {
            machine ClaimLifecycle {
                state open
                final settled
                [*] --> open on "Open a claim"
                open --> settled on "Settle a claim"
            }
        }
    }

    entity Assessment {
        identity id : uuid
        fields {
            verdict : Verdict default("pending")
            assessedAt : datetime
        }
        references {
            claim : Claim 1..1
        }
        operations {
            "Assess a claim" on AssessClaim {
                unsafe
                resolves Claim from assessClaim.claimId
                creates Assessment {
                    claim = Claim
                    verdict = assessClaim.verdict
                    assessedAt = now()
                }
                emits ClaimAssessed {
                    assessmentId = Assessment.id
                    claimId = Claim.id
                }
            }
        }
    }

    command OpenClaim { identity commandId : uuid fields { holder : string } }
    command SettleClaim { identity claimId : uuid fields { } }
    command AssessClaim { identity commandId : uuid fields { claimId : uuid verdict : Verdict } }

    event ClaimOpened { about Claim caused-by OpenClaim fields { claimId : uuid } }
    event ClaimSettled { about Claim caused-by SettleClaim fields { claimId : uuid } }
    event ClaimAssessed { about Assessment caused-by AssessClaim fields { assessmentId : uuid claimId : uuid } }
}
`;

const DISPATCH = `module Dispatch {
    enum ParcelStatus {
        created
        shipped
    }

    entity Parcel {
        identity id : uuid
        fields {
            label : string
            status : ParcelStatus default("created")
            senderNotified : boolean default(false)
            receiverNotified : boolean default(false)
        }
        operations {
            "Create a parcel" on CreateParcel {
                unsafe
                creates Parcel { label = createParcel.label }
                emits ParcelCreated { parcelId = Parcel.id }
            }
            "Ship a parcel" on ShipParcel {
                unsafe
                resolves Parcel from shipParcel.parcelId
                emits ParcelShipped { parcelId = Parcel.id }
            }
            "Notify the sender" on NotifySender {
                unsafe
                resolves Parcel from notifySender.parcelId
                sets Parcel { senderNotified = true }
                emits SenderNotified { parcelId = Parcel.id }
            }
            "Notify the receiver" on NotifyReceiver {
                unsafe
                resolves Parcel from notifyReceiver.parcelId
                sets Parcel { receiverNotified = true }
                emits ReceiverNotified { parcelId = Parcel.id }
            }
        }
        states {
            machine ParcelLifecycle {
                state created
                final shipped
                [*] --> created on "Create a parcel"
                created --> shipped on "Ship a parcel"
            }
        }
    }

    command CreateParcel { identity commandId : uuid fields { label : string } }
    command ShipParcel { identity parcelId : uuid fields { } }
    command NotifySender { identity parcelId : uuid fields { } }
    command NotifyReceiver { identity parcelId : uuid fields { } }

    event ParcelCreated { about Parcel caused-by CreateParcel fields { parcelId : uuid } }
    event ParcelShipped { about Parcel caused-by ShipParcel fields { parcelId : uuid } }
    event SenderNotified { about Parcel caused-by NotifySender fields { parcelId : uuid } }
    event ReceiverNotified { about Parcel caused-by NotifyReceiver fields { parcelId : uuid } }

    reaction NotifySenderOnShipped :: "Tell the sender the parcel left" {
        triggered-by ParcelShipped
        effects NotifySender
    }

    reaction NotifyReceiverOnShipped :: "Tell the receiver the parcel is coming" {
        triggered-by ParcelShipped
        effects NotifyReceiver
    }
}
`;

const BILLING = `module Billing {
    enum InvoiceStatus {
        issued
        paid
        overdue
        writtenOff
    }

    entity Invoice {
        identity id : uuid
        fields {
            amount : decimal
            status : InvoiceStatus default("issued")
            issuedAt : datetime
        }
        operations {
            "Issue an invoice" on IssueInvoice {
                unsafe
                creates Invoice {
                    amount = issueInvoice.amount
                    issuedAt = now()
                }
                emits InvoiceIssued { invoiceId = Invoice.id }
            }
            "Pay an invoice" on PayInvoice {
                unsafe
                resolves Invoice from payInvoice.invoiceId
                emits InvoicePaid { invoiceId = Invoice.id }
            }
            "Mark an invoice overdue" on MarkOverdue {
                unsafe
                resolves Invoice from markOverdue.invoiceId
                emits InvoiceOverdue { invoiceId = Invoice.id }
            }
            "Write an invoice off" on WriteOff {
                unsafe
                resolves Invoice from writeOff.invoiceId
                emits InvoiceWrittenOff { invoiceId = Invoice.id }
            }
        }
        states {
            machine InvoiceLifecycle {
                state issued
                state overdue
                final paid
                final writtenOff
                [*] --> issued on "Issue an invoice"
                issued --> paid on "Pay an invoice"
                overdue --> paid on "Pay an invoice"
                issued --> overdue on "Mark an invoice overdue"
                overdue --> writtenOff on "Write an invoice off"
            }
        }
    }

    command IssueInvoice { identity commandId : uuid fields { amount : decimal } }
    command PayInvoice { identity invoiceId : uuid fields { } }
    command MarkOverdue { identity invoiceId : uuid fields { } }
    command WriteOff { identity invoiceId : uuid fields { } }

    event InvoiceIssued { about Invoice caused-by IssueInvoice fields { invoiceId : uuid } }
    event InvoicePaid { about Invoice caused-by PayInvoice fields { invoiceId : uuid } }
    event InvoiceOverdue { about Invoice caused-by MarkOverdue fields { invoiceId : uuid } }
    event InvoiceWrittenOff { about Invoice caused-by WriteOff fields { invoiceId : uuid } }

    temporal event PaymentDue :: "A business day after the invoice was issued" {
        about Invoice
        reference InvoiceIssued
        offset 1 businessDay
        guard { Invoice.status = issued }
        fields { invoiceId : uuid }
    }

    temporal event WriteOffDue :: "A month after the invoice was issued" {
        about Invoice
        reference InvoiceIssued
        offset 1 months
        guard { Invoice.status = overdue }
        fields { invoiceId : uuid }
    }

    reaction MarkOverdueWhenDue :: "Mark an unpaid invoice overdue" {
        triggered-by PaymentDue
        effects MarkOverdue
    }

    reaction WriteOffWhenDue :: "Write off an invoice still overdue" {
        triggered-by WriteOffDue
        effects WriteOff
    }
}
`;

const PUBLISHING = `module Publishing {
    enum ArticleStatus {
        draft
        review
        published
    }

    enum Visibility {
        hidden
        shown
    }

    entity Article {
        identity id : uuid
        fields {
            title : string
            status : ArticleStatus default("draft")
            visibility : Visibility default("hidden")
        }
        operations {
            "Write an article" on WriteArticle {
                unsafe
                creates Article { title = writeArticle.title }
                emits ArticleWritten { articleId = Article.id }
            }
            "Submit an article" on SubmitArticle {
                unsafe
                resolves Article from submitArticle.articleId
                emits ArticleSubmitted { articleId = Article.id }
            }
            "Publish an article" on PublishArticle {
                unsafe
                resolves Article from publishArticle.articleId
                emits ArticlePublished { articleId = Article.id }
            }
            "Withdraw an article" on WithdrawArticle {
                unsafe
                resolves Article from withdrawArticle.articleId
                emits ArticleWithdrawn { articleId = Article.id }
            }
        }
        states {
            machine ArticleLifecycle {
                state draft
                state review
                state published
                [*] --> draft on "Write an article"
                draft --> review on "Submit an article"
                review --> published on "Publish an article"
                published --> review on "Withdraw an article"
            }
            machine ArticleVisibility {
                state hidden
                state shown
                [*] --> hidden on "Write an article"
                hidden --> shown on "Publish an article"
                shown --> hidden on "Withdraw an article"
            }
        }
    }

    command WriteArticle { identity commandId : uuid fields { title : string } }
    command SubmitArticle { identity articleId : uuid fields { } }
    command PublishArticle { identity articleId : uuid fields { } }
    command WithdrawArticle { identity articleId : uuid fields { } }

    event ArticleWritten { about Article caused-by WriteArticle fields { articleId : uuid } }
    event ArticleSubmitted { about Article caused-by SubmitArticle fields { articleId : uuid } }
    event ArticlePublished { about Article caused-by PublishArticle fields { articleId : uuid } }
    event ArticleWithdrawn { about Article caused-by WithdrawArticle fields { articleId : uuid } }
}
`;

const COVER = `module Cover {
    entity Holder {
        identity id : uuid
        fields {
            name : string
            notified : boolean default(false)
        }
        operations {
            "Notify the holder of a policy" on NotifyPolicyHolder {
                unsafe
                resolves Policy from notifyPolicyHolder.policyId
                resolves Holder from Policy
                sets Holder { notified = true }
                emits HolderNotified { holderId = Holder.id }
            }
            "Notify the holder, clauses reversed" on NotifyHolderReversed {
                unsafe
                resolves Holder from Policy
                resolves Policy from notifyHolderReversed.policyId
                sets Holder { notified = true }
                emits HolderNotified { holderId = Holder.id }
            }
        }
    }

    entity Policy {
        identity id : uuid
        fields {
            label : string
        }
        references {
            holder : Holder 1..1
        }
    }

    command NotifyPolicyHolder { identity commandId : uuid fields { policyId : uuid } }
    command NotifyHolderReversed { identity commandId : uuid fields { policyId : uuid } }

    event HolderNotified { about Holder fields { holderId : uuid } }
}
`;

const VENUES = `module Venues {
    entity Venue {
        identity code : string
        fields {
            name : string
        }
        operations {
            "Rename a venue" on RenameVenue {
                unsafe
                sets Venue { name = renameVenue.name }
                emits VenueRenamed { venueCode = Venue.code }
            }
        }
    }

    entity Source {
        identity name : string
        fields {
            location : string
        }
    }

    entity Member {
        identity id : uuid
        fields {
            name : string
        }
        operations {
            "Enrol a member" on EnrolMember {
                unsafe
                creates Member { name = enrolMember.name }
                emits MemberEnrolled { memberId = Member.id }
            }
        }
    }

    entity Booking {
        identity id : uuid
        fields {
            places : int default(0)
            venueCode : string optional
        }
        operations {
            "Size a booking" on SizeBooking {
                unsafe
                resolves Booking from sizeBooking.slotId
                sets Booking { places = sizeBooking.places }
                emits BookingSized { bookingId = Booking.id }
            }
            "Reset a booking" on ResetBooking {
                unsafe
                sets Booking { places = 0 }
                emits BookingReset { bookingId = Booking.id }
            }
            "Assign a booking to a venue" on AssignBooking {
                unsafe
                sets Booking { venueCode = assignBooking.venueCode }
                emits BookingAssigned { bookingId = Booking.id }
            }
        }
    }

    command RenameVenue { identity commandId : uuid fields { venueCode : string name : string } }
    command EnrolMember { identity commandId : uuid fields { name : string } }
    command SizeBooking { identity commandId : uuid fields { slotId : uuid places : int } }
    command ResetBooking { identity commandId : uuid fields { slotId : uuid } }
    command AssignBooking { identity commandId : uuid fields { bookingId : uuid venueCode : string } }

    event VenueRenamed { about Venue caused-by RenameVenue fields { venueCode : string } }
    event MemberEnrolled { about Member caused-by EnrolMember fields { memberId : uuid } }
    event BookingSized { about Booking caused-by SizeBooking fields { bookingId : uuid } }
    event BookingReset { about Booking caused-by ResetBooking fields { bookingId : uuid } }
    event BookingAssigned { about Booking caused-by AssignBooking fields { bookingId : uuid } }
}
`;

const SHELVING = `organization Shelving :: "Conformance fixture: decisions read through a synchronous query of another context" {
    context Catalogue :: "Products and their status" {
        map {
            upstream Shop : OHS
        }
        module Products {
            enum ProductStatus {
                draft
                active
            }

            aggregate Product {
                identity id : uuid
                fields {
                    name : string
                    status : ProductStatus default("draft")
                }
                operations {
                    "Activate a product" on ActivateProduct {
                        unsafe
                        resolves Product from activateProduct.productId
                        sets Product { status = active }
                        emits ProductActivated { productId = Product.id }
                    }
                }
            }

            command ActivateProduct { identity productId : uuid fields { } }
            event ProductActivated { about Product caused-by ActivateProduct fields { productId : uuid } }
        }
    }

    context Shop :: "Shelves showing products" {
        map {
            downstream Catalogue : Conformist
        }
        module Shelves {
            read-only entity ProductView :: "The product as the shop reads it in the catalogue, at each read" {
                sourced-from Catalogue.Product
                synced-via synchronous-query
                identity id : uuid
                fields {
                    name : string
                    status : ProductStatus
                }
            }

            aggregate Shelf {
                identity id : uuid
                fields {
                    label : string
                    shown : boolean default(false)
                    featured : boolean default(false)
                }
                references {
                    product : ProductView 0..1
                }
                operations {
                    "Show a shelf" on ShowShelf {
                        unsafe
                        precondition productActive { product.status = active } rejects "Only an active product is shown"
                        sets Shelf { shown = true }
                        emits ShelfShown { shelfId = Shelf.id }
                    }
                    "Feature a product on a shelf" on FeatureProduct {
                        unsafe
                        resolves Shelf from featureProduct.shelfId
                        resolves ProductView from featureProduct.productId
                        precondition featuredActive { ProductView.status = active } rejects "Only an active product is featured"
                        sets Shelf { featured = true }
                        emits ProductFeatured { shelfId = Shelf.id }
                    }
                }
            }

            command ShowShelf { identity shelfId : uuid fields { } }
            command FeatureProduct { identity commandId : uuid fields { shelfId : uuid productId : uuid } }
            event ShelfShown { about Shelf caused-by ShowShelf fields { shelfId : uuid } }
            event ProductFeatured { about Shelf caused-by FeatureProduct fields { shelfId : uuid } }
        }
    }
}
`;

const VETTING = `module Vetting {
    entity Registrant {
        identity id : uuid
        fields {
            name : string
        }
    }

    entity Request {
        identity id : uuid
        fields {
            applicant : string
            score : int default(0)
            reference : uuid optional
            doubled : int default(0)
        }
        operations {
            "Vet a request" on VetRequest {
                unsafe
                resolves Request from vetRequest.requestId
                precondition cleared { Checks.vet(Request.applicant) } rejects "The applicant is not cleared"
                emits RequestVetted { requestId = Request.id }
            }
            "Score a request" on ScoreRequest {
                unsafe
                resolves Request from scoreRequest.requestId
                sets Request {
                    score = Checks.score(Request.applicant)
                    reference = Checks.reference(Request.applicant)
                }
                Checks.log(Request.applicant)
                emits RequestScored { requestId = Request.id }
            }
            "Find the registrant" on FindRegistrant {
                unsafe
                resolves Request from findRegistrant.requestId
                precondition known { count(Registry.find(findRegistrant.registrantId)) = 1 } rejects "No such registrant"
                emits RegistrantFound { requestId = Request.id }
            }
            "Double the score" on DoubleScore {
                unsafe
                resolves Request from doubleScore.requestId
                sets Request { doubled = Scoring.double(score) }
                emits ScoreDoubled { requestId = Request.id }
            }
            "Weigh a request" on WeighRequest {
                unsafe
                resolves Request from weighRequest.requestId
                sets Request { score = weight(Request.applicant) }
                emits RequestWeighed { requestId = Request.id }
            }
            "Reassign a request" on ReassignRequest {
                unsafe
                resolves Request from reassignRequest.requestId
                sets Request { applicant = nextApplicant }
                emits RequestReassigned { requestId = Request.id }
            }
            "Count open requests" on CountOpenRequests {
                unsafe
                resolves Request from countOpenRequests.requestId
                precondition few { count(RequestRepository.findOpen()) < 10 } rejects "Too many open requests"
                emits OpenRequestsCounted { requestId = Request.id }
            }
        }
    }

    infrastructure service Checks {
        operations {
            vet(applicant: string) : boolean
            score(applicant: string) : int
            reference(applicant: string) : uuid
            log(applicant: string)
        }
    }

    infrastructure service Registry {
        operations {
            find(id: uuid) : Registrant
        }
    }

    repository RequestRepository for Request {
        findByApplicant(applicant: string) : list<Request>
        findOpen() : list<Request>
    }

    domain service Scoring {
        operations {
            double(n: int) : int {
                safe
                returns n * 2
            }
        }
    }

    command VetRequest { identity requestId : uuid fields { } }
    command ScoreRequest { identity requestId : uuid fields { } }
    command FindRegistrant { identity requestId : uuid fields { registrantId : uuid } }
    command DoubleScore { identity requestId : uuid fields { } }
    command WeighRequest { identity requestId : uuid fields { } }
    command ReassignRequest { identity requestId : uuid fields { } }
    command CountOpenRequests { identity requestId : uuid fields { } }

    event RequestVetted { about Request caused-by VetRequest fields { requestId : uuid } }
    event RequestScored { about Request caused-by ScoreRequest fields { requestId : uuid } }
    event RegistrantFound { about Request caused-by FindRegistrant fields { requestId : uuid } }
    event ScoreDoubled { about Request caused-by DoubleScore fields { requestId : uuid } }
    event RequestWeighed { about Request caused-by WeighRequest fields { requestId : uuid } }
    event RequestReassigned { about Request caused-by ReassignRequest fields { requestId : uuid } }
    event OpenRequestsCounted { about Request caused-by CountOpenRequests fields { requestId : uuid } }
}
`;

const REVIEWING = `module Reviewing {
    enum Verdict {
        cleared
        flagged
    }

    value Note {
        fields {
            text : string
        }
    }

    entity Dossier {
        identity id : uuid
        fields {
            subject : string
            verdict : Verdict optional
            wording : string optional
            note : Note optional
            weight : int default(0)
        }
        operations {
            "Judge a dossier" on JudgeDossier {
                unsafe
                resolves Dossier from judgeDossier.dossierId
                sets Dossier { verdict = Reviewer.verdict(Dossier.subject) }
                emits DossierJudged { dossierId = Dossier.id }
            }
            "Word a dossier" on WordDossier {
                unsafe
                resolves Dossier from wordDossier.dossierId
                sets Dossier {
                    wording = Reviewer.wording(Dossier.subject)
                    note = Reviewer.note(Dossier.subject)
                }
                emits DossierWorded { dossierId = Dossier.id }
            }
            "Weigh a dossier" on WeighDossier {
                unsafe
                resolves Dossier from weighDossier.dossierId
                sets Dossier { weight = Reviewer.weight(Dossier.subject) }
                emits DossierWeighed { dossierId = Dossier.id }
            }
        }
    }

    infrastructure service Reviewer {
        operations {
            verdict(subject: string) : Verdict
            wording(subject: string) : string
            note(subject: string) : Note
            weight(subject: string) : int
        }
    }

    command JudgeDossier { identity dossierId : uuid fields { } }
    command WordDossier { identity dossierId : uuid fields { } }
    command WeighDossier { identity dossierId : uuid fields { } }

    event DossierJudged { about Dossier caused-by JudgeDossier fields { dossierId : uuid } }
    event DossierWorded { about Dossier caused-by WordDossier fields { dossierId : uuid } }
    event DossierWeighed { about Dossier caused-by WeighDossier fields { dossierId : uuid } }
}
`;

const NETWORK = `organization Network :: "Conformance fixture: a stub reads the state of a context it stands in for" {
    context Registry :: "Permits" {
        map {
            upstream Venue : OHS
        }
        module Permits {
            enum PermitStatus {
                active
                lapsed
            }

            entity Permit {
                identity number : string
                fields {
                    status : PermitStatus default("active")
                }
            }
        }
    }

    context Venue :: "Members" {
        map {
            downstream Registry : Conformist
        }
        module Members {
            entity Member {
                identity id : uuid
                fields {
                    permitNumber : string
                    admitted : boolean default(false)
                }
                operations {
                    "Admit a member" on AdmitMember {
                        unsafe
                        resolves Member from admitMember.memberId
                        precondition permitted { PermitGateway.check(Member.permitNumber) } rejects "The member holds no active permit"
                        sets Member { admitted = true }
                        emits MemberAdmitted { memberId = Member.id }
                    }
                }
            }

            infrastructure service PermitGateway {
                operations {
                    check(number: string) : boolean
                }
            }

            command AdmitMember { identity memberId : uuid fields { } }
            event MemberAdmitted { about Member caused-by AdmitMember fields { memberId : uuid } }
        }
    }
}
`;

const BOARDS = `organization Boards :: "Conformance fixture: one name declared by two contexts" {
    context Planning :: "Plans and their boards" {
        module Plans {
            enum PlanStatus {
                open
                archived
            }

            enum Fund {
                seed
                growth
            }

            value Grant {
                fields {
                    amount : decimal
                    fund : Fund
                }
                invariants {
                    seedCapped :: "A seed grant is at most a hundred" {
                        if fund = seed { amount <= 100 }
                        enforcement rejection
                    }
                }
            }

            value Budget {
                fields {
                    amount : decimal
                }
                invariants {
                    nonNegative :: "A plan's budget is never negative" {
                        amount >= 0
                        enforcement rejection
                    }
                }
            }

            entity Board {
                identity id : uuid
                fields {
                    title : string
                    columns : int default(3)
                    status : PlanStatus default("open")
                    budget : Budget optional
                }
                operations {
                    "Add a column" on AddColumn {
                        unsafe
                        resolves Board from addColumn.boardId
                        precondition fewColumns { columns < 10 } rejects "A board has at most ten columns"
                        sets Board { columns = columns + 1 }
                        emits ColumnAdded { boardId = Board.id }
                    }
                    "Archive a board" on ArchiveBoard {
                        unsafe
                        resolves Board from archiveBoard.boardId
                        emits BoardArchived { boardId = Board.id }
                    }
                }
                states {
                    machine BoardLifecycle {
                        state open
                        final archived
                        open --> archived on "Archive a board"
                    }
                }
                invariants {
                    columnsAtLeastOne :: "A board has at least one column" {
                        columns >= 1
                        enforcement rejection
                    }
                }
            }

            command AddColumn { identity boardId : uuid fields { } }
            command ArchiveBoard { identity boardId : uuid fields { } }
            event ColumnAdded { about Board caused-by AddColumn fields { boardId : uuid } }
            event BoardArchived { about Board caused-by ArchiveBoard fields { boardId : uuid } }

            agreement EnoughColumns :: "The plans have at least as many columns as there are directors" {
                participants { Board, Director }
                predicate { sum(Board.columns) >= count(Director) }
                reconciliation ColumnChase {
                    trigger event ColumnAdded
                    detection query
                    compensation { AddColumn }
                }
            }
        }
    }

    context Governance :: "Boards of directors" {
        module Directors {
            enum TermStatus {
                sitting
                dissolved
            }

            enum Fund {
                endowment
            }

            value Budget {
                fields {
                    amount : decimal
                }
                invariants {
                    capped :: "A board's budget is at most a thousand" {
                        amount <= 1000
                        enforcement rejection
                    }
                }
            }

            entity Board {
                identity id : uuid
                fields {
                    name : string
                    seats : int default(5)
                    term : TermStatus default("sitting")
                    budget : Budget optional
                    grant : Grant optional
                }
                operations {
                    "Add a seat" on AddSeat {
                        unsafe
                        resolves Board from addSeat.boardId
                        precondition fewSeats { seats < 12 } rejects "A board has at most twelve seats"
                        sets Board { seats = seats + 1 }
                        emits SeatAdded { boardId = Board.id }
                    }
                    "Dissolve a board" on DissolveBoard {
                        unsafe
                        resolves Board from dissolveBoard.boardId
                        emits BoardDissolved { boardId = Board.id }
                    }
                }
                states {
                    machine BoardTerm {
                        state sitting
                        final dissolved
                        sitting --> dissolved on "Dissolve a board"
                    }
                }
                invariants {
                    seatsAtLeastThree :: "A board has at least three seats" {
                        seats >= 3
                        enforcement alert
                    }
                }
            }

            entity Director {
                identity id : uuid
                fields {
                    name : string
                }
            }

            command AddSeat { identity boardId : uuid fields { } }
            command DissolveBoard { identity boardId : uuid fields { } }
            event SeatAdded { about Board caused-by AddSeat fields { boardId : uuid } }
            event BoardDissolved { about Board caused-by DissolveBoard fields { boardId : uuid } }
        }
    }
}
`;

/** A model written from another by replacements, each of which must apply exactly once. */
function variant(base, pairs) {
    return pairs.reduce((text, [from, to]) => {
        if (text.split(from).length !== 2) throw new Error(`variant: ${JSON.stringify(from)} does not occur exactly once`);
        return text.replace(from, to);
    }, base);
}

const PACKING = `module Packing {
    entity Label {
        identity id : uuid
        fields {
            text : string
            checked : boolean default(false)
        }
        operations {
            check() {
                unsafe
                sets Label { checked = true }
            }
        }
    }

    entity Box {
        identity id : uuid
        fields {
            name : string
            sealed : boolean default(false)
        }
        references {
            labels : Label 0..n
        }
        operations {
            "Open a box" on OpenBox {
                unsafe
                creates Box { name = openBox.name }
                emits BoxOpened { boxId = Box.id }
            }
            "Seal the box" on SealBox {
                unsafe
                resolves Box from sealBox.boxId
                foreach Box.labels as l {
                    resolves Label from l
                    Label.check()
                }
                sets Box { sealed = true }
                emits BoxSealed { boxId = Box.id }
            }
        }
    }

    command OpenBox { identity commandId : uuid fields { name : string } }
    command SealBox { identity boxId : uuid fields { } }

    event BoxOpened { about Box caused-by OpenBox fields { boxId : uuid } }
    event BoxSealed { about Box caused-by SealBox fields { boxId : uuid } }
}
`;

const models = {
    orders: { file: 'operation-semantics.orders.domain', description: 'The orders example after M1 to M3 (§10.8)' },
    shop: { file: 'operation-semantics.shop.domain', description: 'orders+: the orders module in context Ordering, the additions of Appendix B, and context Storefront' },
    tickets: { dsl: TICKETS.replace('%RAISING%', ''), description: 'An error event caused by a command (R2.11, until D3)' },
    'tickets-raising': { dsl: TICKETS.replace('%RAISING%', ' raising TicketNotClosed'), after: 'D3', description: 'The same, the precondition naming its error event (R2.11, after D3)' },
    packing: { dsl: PACKING, description: 'A foreach over a collection: empty on an instance the run created, not held in a generation read (R3.5, R3.7)' },
    counters: { dsl: COUNTERS, description: 'Postconditions, idempotence, clause order, integer identities, decimals, immutable fields' },
    accounts: { dsl: ACCOUNTS, description: 'Names in a body, value operations, repositories, calls that issue commands, inline calls, guards, time' },
    calc: { dsl: CALC, description: 'Expressions, evaluated through safe operations' },
    workflow: { dsl: WORKFLOW, description: 'State machines: candidates, guards, several machines, defects' },
    library: { dsl: LIBRARY, description: 'Invariants and constraints: state invariants, unique, future, duplicate detection, names in a rule' },
    flow: { dsl: FLOW, description: 'Payload completion, reaction arguments, cycles' },
    credit: { dsl: CREDIT, description: 'A service stub that decides a precondition' },
    lab: { dsl: LAB, description: 'What cannot run: one operation per reason' },
    storage: { dsl: STORAGE, description: 'Names in a body: bare members of two enums that share them, a child collection under its derived name' },
    boards: { dsl: BOARDS, description: 'One entity name declared by two contexts, each with its own operation (R8.1, §10.1)' },
    network: { dsl: NETWORK, description: 'A stub of one context that reads the state of another, which it stands in for (R11.3)' },
    vetting: { dsl: VETTING, description: 'Stubs (§11): service operations of each return type, a precondition decided by a stub, a domain service with a body' },
    reviewing: { dsl: REVIEWING, description: 'Stubs a prompt answers (R11.1): service operations that return an enum, a text, a value of one text, and an int no prompt answers' },
    shelving: { dsl: SHELVING, description: 'A synchronous view read inside a step, by a path through a reference and by resolves (R8.5)' },
    venues: { dsl: VENUES, description: 'Which fields designate an entity (R2.5): <e> and the identity’s name, never a plain-typed name alone, and the field an operation resolves its owner from' },
    cover: { dsl: COVER, description: 'A target reached through the operation’s own resolves chain (R2.2, R2.5, R2.7)' },
    claims: { dsl: CLAIMS, description: 'The generator’s alignments (§13.3, 4): resolves the latest of several assessments (OPS-W04)' },
    dispatch: { dsl: DISPATCH, description: 'The generator’s alignments (§13.3, 3): two reactions to one event, due at one instant' },
    billing: { dsl: BILLING, description: 'The generator’s alignments (§13.3, 2): deadlines a business day and a month after their reference event' },
    'publishing-own': {
        dsl: variant(PUBLISHING, [
            ['        draft\n        review\n        published\n    }\n\n    enum Visibility', '        draft\n        review\n        published\n        featured\n    }\n\n    enum Visibility'],
            ['                emits ArticleWithdrawn { articleId = Article.id }\n            }\n', '                emits ArticleWithdrawn { articleId = Article.id }\n            }\n            "Hide an article" on HideArticle {\n                unsafe\n                resolves Article from hideArticle.articleId\n                emits ArticleHidden { articleId = Article.id }\n            }\n            "Show an article" on ShowArticle {\n                unsafe\n                resolves Article from showArticle.articleId\n                emits ArticleShown { articleId = Article.id }\n            }\n            "Feature an article" on FeatureArticle {\n                unsafe\n                resolves Article from featureArticle.articleId\n                emits ArticleFeatured { articleId = Article.id }\n            }\n'],
            ['                state published\n', '                state published\n                state featured\n'],
            ['                published --> review on "Withdraw an article"\n', '                published --> review on "Withdraw an article"\n                published --> featured on "Feature an article"\n'],
            ['                shown --> hidden on "Withdraw an article"\n', '                shown --> hidden on "Withdraw an article"\n                shown --> hidden on "Hide an article"\n                hidden --> shown on "Show an article"\n                shown --> shown on "Feature an article"\n'],
            ['    command WithdrawArticle { identity articleId : uuid fields { } }\n', '    command WithdrawArticle { identity articleId : uuid fields { } }\n    command HideArticle { identity articleId : uuid fields { } }\n    command ShowArticle { identity articleId : uuid fields { } }\n    command FeatureArticle { identity articleId : uuid fields { } }\n'],
            ['    event ArticleWithdrawn { about Article caused-by WithdrawArticle fields { articleId : uuid } }\n', '    event ArticleWithdrawn { about Article caused-by WithdrawArticle fields { articleId : uuid } }\n    event ArticleHidden { about Article caused-by HideArticle fields { articleId : uuid } }\n    event ArticleShown { about Article caused-by ShowArticle fields { articleId : uuid } }\n    event ArticleFeatured { about Article caused-by FeatureArticle fields { articleId : uuid } }\n'],
        ]),
        description: 'The publishing model, its visibility machine with operations of its own, and a lifecycle step that needs the article shown (§13.3, SYN-W022)',
    },
    publishing: { dsl: PUBLISHING, description: 'The generator’s alignments (§13.3, 1): one entity, two machines, operations taking both' },
    'transition-emits': { dsl: TRANSITION_EMITS, after: 'D14', description: 'Events declared on transitions (R6.1, after D14)' },
    'flow-mapped': { dsl: FLOW.replace('        effects AssignJob\n', '        effects AssignJob { assignee = "night shift" }\n'), after: 'D4', description: 'The flow model, its reaction mapping the field the event does not carry (R6.6, after D4)' },
    'counters-scaled': { dsl: COUNTERS.replace('ratio : decimal default(0)', 'ratio : decimal default(0) scale(2)'), after: 'D24', description: 'The counters model, its ratio declared with two decimals (R3.4, after D24)' },
    market: { dsl: MARKET, after: 'D10', description: 'A read-only entity sourced from an entity of another context, with a field map and a refresh clause (R8.4, R8.6, after D10)' },
    'workflow-on-command': {
        dsl: variant(WORKFLOW, [
            ['                hidden --> shown on "Publish"\n', '                hidden --> shown on PublishDoc\n'],
            ['                approved --> archived on "Publish"\n', '                approved --> archived on "Publish"\n                approved --> archived on ArchiveDoc\n                rejected --> archived on RetireDoc\n'],
            ['            "Touch" on TouchDoc {', '            "Archive" on ArchiveDoc {\n                unsafe\n                resolves Doc from archiveDoc.docId\n                emits DocArchived { docId = Doc.id }\n            }\n            "Touch" on TouchDoc {'],
            ['            "Write a note" on WriteNote {', '            "Archive a note" on ArchiveDoc {\n                unsafe\n                emits NoteArchived { noteId = Note.id }\n            }\n            "Write a note" on WriteNote {'],
            ['    command TouchDoc {', '    command ArchiveDoc { identity docId : uuid fields { } }\n    command RetireDoc { identity docId : uuid fields { } }\n    command TouchDoc {'],
            ['    event DocTouched {', '    event DocArchived { about Doc caused-by ArchiveDoc fields { docId : uuid } }\n    event NoteArchived { about Note caused-by ArchiveDoc fields { noteId : uuid } }\n    event DocTouched {'],
        ]),
        description: 'The workflow model, three transitions naming a command: PublishDoc, handled by one operation; ArchiveDoc, by two; RetireDoc, by none (R4.1, OPS-W11)',
    },
};
for (const [name, m] of Object.entries(models)) if (m.dsl && m.dsl === (name === 'flow-mapped' ? FLOW : name === 'counters-scaled' ? COUNTERS : undefined)) throw new Error(`model ${name}: its replacement did not apply`);

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------

const cases = [];
const add = c => cases.push(c);
const ordersGiven = (...more) => ({ fixture: 'orders-base', add: more });
const shopGiven = (...more) => ({ fixture: 'shop-base', add: more, run: { options: { disabledRecurringEvents: ['DailyReview'] } } });
const O1 = (status, lines = [L1()], opts) => order('d1', status, lines, opts);
const Y1 = (status, opts) => payment('b1', 'd1', status, opts);
const O = key('Order', 'd1');
const P1 = key('Product', 'a1');
const notify = (customerTag, message) => ({ target: 'NotificationService.notifyCustomer', arguments: { customerId: id(customerTag), message }, stub: 'NotificationService.notifyCustomer' });
const tr = (machine, from, to, about) => ({ machine, from, to, ...(about ? { about } : {}) });
const placeOrder = (lines = [lineRequest('a1', 2, 100)], customerTag = 'c1', cmd = 'e1') => ({ invoke: { command: 'PlaceOrder', operation: 'Place a new order', arguments: { commandId: id(cmd), customerId: id(customerTag), lines, shippingAddress: A1 } } });

// ---- §2 One command, step by step (orders) --------------------------------

add({
    id: '2.01-place-a-new-order',
    title: 'Placing an order creates the order and its lines, takes the start transition and raises OrderPlaced',
    rules: ['R2.1', 'R2.2', 'R2.6', 'R3.3', 'R3.5', 'R3.10', 'R4.3', 'R6.1', 'R6.3'],
    operations: ['Place a new order', 'computeTotal'],
    model: 'orders',
    given: ordersGiven(),
    when: [placeOrder()],
    then: {
        steps: [
            {
                step: 1, kind: 'command', outcome: 'accepted', at: T0, about: 'Order:?O', operation: 'Place a new order', command: { name: 'PlaceOrder', arguments: { commandId: id('e1') } },
                transitions: [tr('OrderLifecycle', '[*]', 'draft')],
                created: ['Order:?O', 'OrderLine:?L'],
                events: [{ name: 'OrderPlaced', payload: { orderId: '?O', customerId: id('c1'), totalAmount: money(200), placedAt: T0 } }],
                calls: [], defects: [], alerts: [],
            },
        ],
        state: [
            { instance: 'Order:?O', slots: { status: 'draft', totalAmount: money(200), placedAt: T0, createdAt: T0, confirmedAt: null, shippingAddress: A1, customer: ref('Customer', 'c1'), lines: [{ $entity: 'OrderLine', $id: '?L', quantity: 2, productPrice: money(100), total: money(200), product: ref('Product', 'a1') }] } },
        ],
        agenda: [],
        checks: [
            { about: 'Order:?O', source: { kind: 'invariant', name: 'Order.productMustBeAvailable' }, holds: true, enforcement: 'rejection' },
            { about: 'Order:?O', source: { kind: 'invariant', name: 'Order.deliveryOnTime' }, holds: true, enforcement: 'alert' },
        ],
    },
});

add({
    id: '2.02-refused-by-a-precondition',
    title: 'A suspended customer cannot place an order: refused with the model’s reason, nothing created, no event',
    rules: ['R2.8', 'R2.9', 'R2.10', 'R2.11'],
    model: 'orders',
    given: ordersGiven(),
    when: [placeOrder(undefined, 'c2')],
    then: {
        steps: [{ step: 1, kind: 'command', outcome: 'rejected', operation: 'Place a new order', rejection: { kind: 'precondition', precondition: 'customerMustBeActive', condition: 'Customer.status = active', reason: 'A suspended or closed customer may not place an order' }, events: [], created: [] }],
        state: [{ count: { entity: 'Order', is: 0 } }],
        agenda: [],
    },
});

add({
    id: '2.03-unknown-precondition',
    title: 'A customer no instance has: the precondition is unknown, the command refused, the binding named',
    rules: ['R2.7', 'R2.8'],
    model: 'orders',
    given: ordersGiven(),
    when: [placeOrder(undefined, 'c9')],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'customerMustBeActive', unknown: true, unresolved: ['Customer'] } }], state: [{ count: { entity: 'Order', is: 0 } }] },
});

add({
    id: '2.04-argument-breaks-a-value-invariant',
    title: 'A requested line whose total is not price × quantity is refused before anything is read',
    rules: ['R2.4', 'R2.9'],
    model: 'orders',
    given: ordersGiven(),
    when: [placeOrder([{ productId: id('a1'), quantity: 2, productPrice: money(100), total: money(150) }])],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'invariant', invariant: 'lineTotalConsistency', reason: 'Line total must equal unit price multiplied by quantity' } }] },
});

add({
    id: '2.05-malformed-argument',
    title: 'A cancellation reason longer than 500 characters is malformed',
    rules: ['R2.4', 'R2.9'],
    model: 'orders',
    given: ordersGiven(O1('confirmed')),
    when: [{ invoke: { command: 'CancelOrder', operation: 'Cancel an order', arguments: { orderId: id('d1'), reason: 'x'.repeat(501) } } }],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'malformed', field: 'reason', constraint: 'maxLength(500)' } }], state: [{ instance: O, slots: { status: 'confirmed' } }] },
});

add({
    id: '2.06-target-not-found',
    title: 'Confirming an order no instance has',
    rules: ['R2.5', 'R2.9'],
    model: 'orders',
    given: ordersGiven(),
    when: [{ invoke: { command: 'ConfirmOrder', operation: 'Confirm an order after payment', arguments: { orderId: id('dd') } } }],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'not-found', reason: `No Order with identity ${id('dd')}` } }] },
});

add({
    id: '2.07-invoked-from-a-card',
    title: 'From the order’s card, the field that designates the order is filled with its identity',
    rules: ['R2.1', 'R2.5'],
    model: 'orders',
    given: ordersGiven(O1('draft'), Y1('captured')),
    when: [{ invoke: { command: 'ConfirmOrder', operation: 'Confirm an order after payment', from: O, arguments: {} } }],
    then: { steps: [{ step: 1, outcome: 'accepted', about: O, command: { name: 'ConfirmOrder', arguments: { orderId: id('d1') } }, transitions: [tr('OrderLifecycle', 'draft', 'confirmed')] }] },
});

add({
    id: '2.08-card-and-argument-disagree',
    title: 'From one order’s card, with an argument that designates another order: malformed',
    rules: ['R2.5', 'R2.9'],
    model: 'orders',
    given: ordersGiven(O1('draft'), order('d2', 'draft', [line('f2', 'a1', 1, 100)])),
    when: [{ invoke: { command: 'ConfirmOrder', operation: 'Confirm an order after payment', from: O, arguments: { orderId: id('d2') } } }],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'malformed', field: 'orderId' } }] },
});

add({
    id: '2.09-no-target',
    title: 'A command that designates no gizmo runs only from a gizmo’s card',
    rules: ['R2.5', 'R2.9'],
    codes: ['OPS-W03'],
    model: 'lab',
    given: { add: [{ $entity: 'Gizmo', $context: 'Core', $id: id('91'), label: 'first', status: 'fresh' }] },
    when: [
        { invoke: { command: 'RenameGizmo', operation: 'Rename a gizmo', arguments: { commandId: id('e9'), label: 'renamed' } } },
        { invoke: { command: 'RenameGizmo', operation: 'Rename a gizmo', from: key('Gizmo', '91', 'Core'), arguments: { commandId: id('ea'), label: 'renamed' } } },
    ],
    then: {
        steps: [
            { step: 1, outcome: 'rejected', rejection: { kind: 'no-target' } },
            { step: 2, outcome: 'accepted', about: key('Gizmo', '91', 'Core'), changes: [{ target: key('Gizmo', '91', 'Core'), path: 'label', from: 'first', to: 'renamed' }] },
        ],
    },
});

add({
    id: '2.10-a-creation-never-acts-on-an-existing-instance',
    title: 'Making a gizmo from a gizmo’s card makes another one; the transition from fresh is never taken',
    rules: ['R2.6'],
    codes: ['OPS-D03'],
    model: 'lab',
    given: { add: [{ $entity: 'Gizmo', $context: 'Core', $id: id('91'), label: 'first', status: 'fresh' }] },
    when: [{ invoke: { command: 'MakeGizmo', operation: 'Make a gizmo', from: key('Gizmo', '91', 'Core'), arguments: { commandId: id('e9'), label: 'second' } } }],
    then: {
        steps: [{ step: 1, outcome: 'accepted', about: 'Core.Gizmo:?G', created: ['Core.Gizmo:?G'], transitions: [tr('GizmoLifecycle', '[*]', 'fresh')] }],
        state: [{ instance: key('Gizmo', '91', 'Core'), slots: { label: 'first', status: 'fresh' } }, { count: { entity: 'Gizmo', context: 'Core', is: 2 } }],
    },
});

add({
    id: '2.11-no-handler',
    title: 'A command no operation handles is refused before any step',
    rules: ['R2.3'],
    codes: ['OPS-N01'],
    model: 'lab',
    given: {},
    when: [{ invoke: { command: 'Unhandled', arguments: { commandId: id('e9') } } }],
    then: { steps: [], error: { code: 'OPS-N01' } },
});

const T1 = (status, resolution = null) => ({ $entity: 'Ticket', $id: id('71'), title: 'Printer jam', status, resolution });
const TK = key('Ticket', '71');
add({
    id: '2.12-error-event-of-a-refusal-until-D3',
    title: 'Until preconditions name their error events: a refused CloseTicket raises the error event caused by it, and its reaction follows',
    rules: ['R2.11', 'R6.2', 'R6.5'],
    applies: { until: 'D3' },
    model: 'tickets',
    given: { add: [T1('open')] },
    when: [{ invoke: { command: 'CloseTicket', operation: 'Close a ticket', arguments: { ticketId: id('71') } } }],
    then: {
        steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'hasResolution', reason: 'A ticket is closed with its resolution', errorEvent: 'TicketNotClosed' }, events: [{ name: 'TicketNotClosed', payload: { ticketId: id('71'), reason: 'A ticket is closed with its resolution', failedAt: T0 } }] }],
        agenda: [{ kind: 'command', command: 'EscalateTicket', arguments: { ticketId: id('71') }, due: T0, causedBy: { step: 1, event: 'TicketNotClosed' } }],
    },
});

add({
    id: '2.13-error-event-whatever-the-kind-until-D3',
    title: 'Until D3, a refusal by the machine raises the error event too',
    rules: ['R2.11', 'R4.2'],
    applies: { until: 'D3' },
    model: 'tickets',
    given: { add: [T1('closed', 'fixed it')] },
    when: [{ invoke: { command: 'CloseTicket', operation: 'Close a ticket', arguments: { ticketId: id('71'), resolution: 'fixed again' } } }],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'not-in-state', state: 'closed' }, events: [{ name: 'TicketNotClosed', payload: { ticketId: id('71'), failedAt: T0 } }] }] },
});

add({
    id: '2.14-error-event-named-by-the-precondition-after-D3',
    title: 'After D3: the precondition that names the error event raises it; a refusal by the machine raises nothing',
    rules: ['R2.11'],
    applies: { after: 'D3' },
    model: 'tickets-raising',
    given: { add: [T1('open'), { $entity: 'Ticket', $id: id('72'), title: 'Broken chair', status: 'closed', resolution: 'replaced' }] },
    when: [
        { invoke: { command: 'CloseTicket', operation: 'Close a ticket', arguments: { ticketId: id('71') } } },
        { invoke: { command: 'CloseTicket', operation: 'Close a ticket', arguments: { ticketId: id('72'), resolution: 'again' } } },
    ],
    then: {
        steps: [
            { step: 1, outcome: 'rejected', rejection: { kind: 'precondition', errorEvent: 'TicketNotClosed' }, events: [{ name: 'TicketNotClosed' }] },
            { step: 2, outcome: 'rejected', rejection: { kind: 'not-in-state' }, events: [] },
        ],
    },
});

add({
    id: '2.15-atomicity',
    title: 'Cancelling an order whose second line names a product no instance has: nothing of the step remains, the first line’s restock included',
    rules: ['R2.7', 'R2.12', 'R3.9'],
    model: 'orders',
    given: ordersGiven(O1('confirmed', [L1(), line('f2', 'a9', 1, 100)])),
    when: [{ invoke: { command: 'CancelOrder', operation: 'Cancel an order', arguments: { orderId: id('d1') } } }],
    then: {
        steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'not-found', reason: `No Product with identity ${id('a9')}` }, events: [] }],
        state: [{ instance: O, slots: { status: 'confirmed', cancelledAt: null } }, { instance: P1, slots: { stockQuantity: 10 } }],
    },
});

const C1 = (extra = {}) => ({ $entity: 'Counter', $id: 1, label: 'first', value: 5, a: 1, b: 2, ratio: 0, seal: null, ...extra });
const CK = key('Counter', 1);
const increment = cmd => ({ invoke: { command: 'Increment', operation: 'Increment', arguments: { commandId: id(cmd), counterNumber: 1 } } });
add({
    id: '2.16-postcondition-defect-and-returns',
    title: 'A false postcondition does not refuse: the step stands with OPS-D10; the operation’s returns is recorded',
    rules: ['R2.13', 'R3.13'],
    codes: ['OPS-D10'],
    model: 'counters',
    given: { add: [C1()] },
    when: [increment('e21')],
    then: { steps: [{ step: 1, outcome: 'accepted', changes: [{ target: CK, path: 'value', from: 5, to: 6 }], defects: [{ code: 'OPS-D10' }], returned: 6, events: [{ name: 'Incremented', payload: { number: 1 } }] }] },
});

add({
    id: '2.17-idempotence-checked',
    title: 'An idempotent operation applied again with the same arguments changes a slot: OPS-D11',
    rules: ['R2.14'],
    codes: ['OPS-D11'],
    model: 'counters',
    given: { add: [C1()] },
    when: [increment('e21'), increment('e21')],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', defects: [{ code: 'OPS-D10' }] },
            { step: 2, outcome: 'accepted', changes: [{ target: CK, path: 'value', from: 6, to: 7 }], defects: [{ code: 'OPS-D10' }, { code: 'OPS-D11' }] },
        ],
    },
});

add({
    id: '2.18-evaluating-a-safe-operation',
    title: 'Evaluating a safe operation from a card returns its value and appends nothing',
    rules: ['R2.14', 'R3.4'],
    operations: ['computeTotal'],
    model: 'orders',
    given: ordersGiven(),
    when: [{ evaluate: { operation: 'PricingCalculator.computeTotal', arguments: { lines: [lineRequest('a1', 2, 100), lineRequest('a1', 2, 100)] }, expect: { returns: money(400) } } }],
    then: { steps: [] },
});

add({
    id: '2.19-replay-passes-over-a-probe',
    title: 'A replay passes over a probe, even one the interpreter would now accept',
    rules: ['R2.16'],
    model: 'orders',
    given: {
        ...ordersGiven(O1('draft'), Y1('captured')),
        log: [{ step: 1, at: at('08:55'), kind: 'command', outcome: 'rejected', probe: true, about: ref('Order', 'd1'), operation: 'Confirm an order after payment', command: { name: 'ConfirmOrder', arguments: { orderId: id('d1') } }, rejection: { kind: 'precondition', precondition: 'paymentMustBeCaptured', reason: 'An order is only confirmed once its payment has been captured' }, events: [] }],
    },
    when: [{ replay: {} }],
    then: { messages: [], agenda: [], state: [{ instance: O, slots: { status: 'draft' } }] },
});

add({
    id: '2.20-checking-probes',
    title: 'Checking the probes: a probe the interpreter would accept is reported',
    rules: ['R2.16'],
    codes: ['OPS-R04'],
    model: 'orders',
    given: {
        ...ordersGiven(O1('draft'), Y1('captured')),
        log: [{ step: 1, at: at('08:55'), kind: 'command', outcome: 'rejected', probe: true, about: ref('Order', 'd1'), operation: 'Confirm an order after payment', command: { name: 'ConfirmOrder', arguments: { orderId: id('d1') } }, rejection: { kind: 'precondition', precondition: 'paymentMustBeCaptured', reason: 'An order is only confirmed once its payment has been captured' }, events: [] }],
    },
    when: [{ checkProbes: {} }],
    then: { messages: [{ code: 'OPS-R04', step: 1 }], steps: [] },
});

// ---- The confirmation scenario (R2.15) ------------------------------------------

add({
    id: '2.21-phase-7-scenario',
    title: 'Confirming an unpaid order is refused and offers to process the payment; refused again, it offers the capture; captured, the confirmation succeeds and its reaction follows',
    rules: ['R2.15', 'R2.7', 'R2.8', 'R3.3', 'R4.4', 'R6.1', 'R6.5', 'R6.6', 'R6.7', 'R7.6'],
    operations: ['Confirm an order after payment', 'Process payment for an order', 'Capture a payment', 'Notify customer when order is confirmed', 'notifyCustomer'],
    codes: ['OPS-S01', 'OPS-S02'],
    model: 'orders',
    given: ordersGiven(O1('draft')),
    when: [
        { invoke: { command: 'ConfirmOrder', operation: 'Confirm an order after payment', arguments: { orderId: id('d1') } } },
        { invoke: { command: 'ProcessPayment', operation: 'Process payment for an order', arguments: { orderId: id('d1'), method: 'creditCard' } } },
        { expect: { steps: [{ step: 1, outcome: 'rejected' }, { step: 2, outcome: 'accepted', about: 'Payment:?Y' }] } },
        { invoke: { command: 'ConfirmOrder', operation: 'Confirm an order after payment', arguments: { orderId: id('d1') } } },
        { invoke: { command: 'CapturePayment', operation: 'Capture a payment', arguments: { paymentId: '?Y' } } },
        { invoke: { command: 'ConfirmOrder', operation: 'Confirm an order after payment', arguments: { orderId: id('d1') } } },
        { expect: { agenda: [{ kind: 'command', command: 'NotifyOrderConfirmation', arguments: { orderId: id('d1') }, due: T0, causedBy: { step: 5, event: 'OrderConfirmed' } }] } },
        { next: {} },
    ],
    then: {
        steps: [
            { step: 1, outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'paymentMustBeCaptured', condition: 'Payment.status = captured', reason: 'An order is only confirmed once its payment has been captured', unknown: true, unresolved: ['Payment'] }, events: [], offers: [{ precondition: 'paymentMustBeCaptured', operations: ['Process payment for an order'] }] },
            { step: 2, outcome: 'accepted', about: 'Payment:?Y', created: ['Payment:?Y'], transitions: [tr('PaymentLifecycle', '[*]', 'pending')], events: [{ name: 'PaymentProcessed', payload: { paymentId: '?Y', orderId: id('d1'), amount: money(200), method: 'creditCard', processedAt: T0 } }], defects: [] },
            { step: 3, outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'paymentMustBeCaptured', unknown: false }, offers: [{ precondition: 'paymentMustBeCaptured', operations: ['Capture a payment'] }] },
            { step: 4, outcome: 'accepted', about: 'Payment:?Y', transitions: [tr('PaymentLifecycle', 'pending', 'captured')], events: [{ name: 'PaymentCaptured', payload: { paymentId: '?Y', orderId: id('d1'), capturedAt: T0 } }] },
            { step: 5, outcome: 'accepted', about: O, transitions: [tr('OrderLifecycle', 'draft', 'confirmed')], changes: [{ target: O, path: 'status', from: 'draft', to: 'confirmed' }, { target: O, path: 'confirmedAt', from: null, to: T0 }], events: [{ name: 'OrderConfirmed', payload: { orderId: id('d1'), confirmedAt: T0 } }] },
            { step: 6, outcome: 'accepted', about: O, operation: 'Notify customer when order is confirmed', causedBy: { step: 5, event: 'OrderConfirmed' }, transitions: [], changes: [], calls: [notify('c1', 'Your order has been confirmed'), { target: 'Shipping.PrepareShipment', arguments: { orderId: id('d1') }, stub: null }], events: [{ name: 'OrderConfirmationNotified', payload: { orderId: id('d1') } }] },
        ],
        state: [{ instance: 'Payment:?Y', slots: { status: 'captured', amount: money(200), createdAt: T0, order: ref('Order', 'd1') } }, { instance: O, slots: { status: 'confirmed', confirmedAt: T0 } }],
        agenda: [],
        stubs: [{ operation: 'NotificationService.notifyCustomer', author: 'default' }],
    },
});

// ---- The other operations of the orders model, end to end -------------------

add({
    id: '2.22-cancel-an-order',
    title: 'Cancelling a confirmed order of two lines restocks its product twice, in one step',
    rules: ['R3.2', 'R3.7', 'R3.9', 'R3.10', 'R2.7', 'R2.2'],
    operations: ['Cancel an order', 'restock', 'increase'],
    model: 'orders',
    given: ordersGiven(O1('confirmed', [L1(), line('f3', 'a1', 2, 100)])),
    when: [{ invoke: { command: 'CancelOrder', operation: 'Cancel an order', arguments: { orderId: id('d1'), reason: 'changed mind' } } }],
    then: {
        steps: [{
            step: 1, outcome: 'accepted', about: O, transitions: [tr('OrderLifecycle', 'confirmed', 'cancelled')],
            changes: [{ target: O, path: 'status', from: 'confirmed', to: 'cancelled' }, { target: O, path: 'cancelledAt', from: null, to: T0 }, { target: P1, path: 'stockQuantity', from: 10, to: 14 }],
            events: [{ name: 'OrderCancelled', payload: { orderId: id('d1'), lines: [ref('OrderLine', 'f1'), ref('OrderLine', 'f3')], reason: 'changed mind', cancelledAt: T0 } }],
            calls: [], defects: [],
        }],
        agenda: [],
    },
});

add({
    id: '2.23-ship-a-confirmed-order',
    title: 'Shipping a confirmed, paid order',
    rules: ['R4.2', 'R2.7'],
    operations: ['Ship a confirmed order'],
    model: 'orders',
    given: ordersGiven(O1('confirmed'), Y1('captured')),
    when: [{ invoke: { command: 'ShipOrder', operation: 'Ship a confirmed order', arguments: { orderId: id('d1'), trackingNumber: 'TRK 001' } } }],
    then: { steps: [{ step: 1, outcome: 'accepted', transitions: [tr('OrderLifecycle', 'confirmed', 'shipped')], changes: [{ target: O, path: 'shippedAt', from: null, to: T0 }], events: [{ name: 'OrderShipped', payload: { orderId: id('d1'), shippedAt: T0, trackingNumber: 'TRK 001' } }] }], agenda: [] },
});

add({
    id: '2.24-deliver-and-notify',
    title: 'Delivering a shipped order; its reaction notifies the customer in a later step',
    rules: ['R4.5', 'R6.5', 'R6.7'],
    operations: ['Deliver a shipped order', 'Notify customer of delivery'],
    model: 'orders',
    given: ordersGiven(O1('shipped'), Y1('captured')),
    when: [{ invoke: { command: 'DeliverOrder', operation: 'Deliver a shipped order', arguments: { orderId: id('d1') } } }, { next: {} }],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', transitions: [tr('OrderLifecycle', 'shipped', 'delivered')], events: [{ name: 'OrderDelivered', payload: { orderId: id('d1'), deliveredAt: T0 } }] },
            { step: 2, outcome: 'accepted', operation: 'Notify customer of delivery', causedBy: { step: 1, event: 'OrderDelivered' }, transitions: [], calls: [notify('c1', 'Your order has been delivered')], events: [{ name: 'OrderDeliveryNotified', payload: { orderId: id('d1') } }] },
        ],
        state: [{ instance: O, slots: { status: 'delivered', deliveredAt: T0 } }],
        agenda: [],
    },
});

add({
    id: '2.25-refund-and-notify',
    title: 'Refunding the captured payment of a cancelled order; its reaction notifies the customer',
    rules: ['R2.8', 'R6.6'],
    operations: ['Refund a captured payment', 'Notify customer of refund'],
    model: 'orders',
    given: ordersGiven(O1('cancelled'), Y1('captured')),
    when: [{ invoke: { command: 'RefundPayment', operation: 'Refund a captured payment', arguments: { paymentId: id('b1'), reason: 'order cancelled' } } }, { runUntilQuiet: {} }],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', about: key('Payment', 'b1'), transitions: [tr('PaymentLifecycle', 'captured', 'refunded')], events: [{ name: 'PaymentRefunded', payload: { paymentId: id('b1'), orderId: id('d1'), amount: money(200), reason: 'order cancelled', refundedAt: T0 } }] },
            { step: 2, outcome: 'accepted', operation: 'Notify customer of refund', command: { name: 'NotifyPaymentRefund', arguments: { paymentId: id('b1') } }, causedBy: { step: 1, event: 'PaymentRefunded' }, calls: [notify('c1', 'Your refund has been processed')], events: [{ name: 'PaymentRefundNotified', payload: { paymentId: id('b1') } }] },
        ],
        agenda: [],
    },
});

add({
    id: '2.26-refund-refused',
    title: 'The payment of a confirmed order cannot be refunded',
    rules: ['R2.8'],
    model: 'orders',
    given: ordersGiven(O1('confirmed'), Y1('captured')),
    when: [{ invoke: { command: 'RefundPayment', operation: 'Refund a captured payment', arguments: { paymentId: id('b1') } } }],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'orderCancelledForRefund', reason: 'Only the payment of a cancelled order may be refunded' }, events: [] }] },
});

add({
    id: '2.27-process-payment-refused',
    title: 'A payment taken on a confirmed order is refused and raises nothing: since M1 no error event is caused by ProcessPayment',
    rules: ['R2.8', 'R2.11'],
    model: 'orders',
    given: ordersGiven(O1('confirmed'), Y1('captured')),
    when: [{ invoke: { command: 'ProcessPayment', operation: 'Process payment for an order', arguments: { orderId: id('d1'), method: 'paypal' } } }],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'orderMustBeDraft', reason: 'Payment may only be taken for an order that is still a draft' }, events: [] }], agenda: [], state: [{ count: { entity: 'Payment', is: 1 } }] },
});

// ---- The card's actions (R2.17 to R2.19) ------------------------------------

add({
    id: '2.28-what-a-card-lists',
    title: 'An order’s card lists its own operations, each tried, then the one that designates it, then the class’s creation; a customer’s card the creation that designates it; a class its "new" actions; a product’s card nothing',
    rules: ['R2.17', 'R2.5', 'R2.6', 'R2.18', 'R2.4'],
    model: 'orders',
    given: ordersGiven(O1('draft'), Y1('pending')),
    when: [
        {
            list: {
                on: O,
                expect: [
                    { operation: 'Confirm an order after payment', owner: 'Order', command: 'ConfirmOrder', on: 'instance', from: O, arguments: { orderId: id('d1') }, missing: [], outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'paymentMustBeCaptured' }, class: 'executable', codes: ['OPS-W04'], issuedBy: null },
                    { operation: 'Cancel an order', on: 'instance', from: O, missing: [], outcome: 'accepted' },
                    { operation: 'Ship a confirmed order', on: 'instance', from: O, outcome: 'rejected', rejection: { kind: 'not-in-state' } },
                    { operation: 'Deliver a shipped order', on: 'instance', outcome: 'rejected', rejection: { kind: 'not-in-state' } },
                    { operation: 'Cancel an order on payment failure', on: 'instance', outcome: 'accepted', class: 'with a stub', issuedBy: [{ reaction: 'CancelOrderOnPaymentFailed' }] },
                    { operation: 'Notify customer when order is confirmed', on: 'instance', outcome: 'accepted', issuedBy: [{ reaction: 'NotifyCustomerOnOrderConfirmed' }] },
                    { operation: 'Notify customer of delivery', on: 'instance', outcome: 'accepted', issuedBy: [{ reaction: 'NotifyCustomerOnOrderDelivered' }] },
                    { operation: 'Process payment for an order', owner: 'Payment', command: 'ProcessPayment', on: 'instance', from: null, arguments: { orderId: id('d1') }, missing: ['method'] },
                    { operation: 'Place a new order', owner: 'Order', command: 'PlaceOrder', on: 'new', from: null, missing: ['customerId', 'lines', 'shippingAddress'] },
                ],
            },
        },
        { list: { on: key('Customer', 'c1'), expect: [{ operation: 'Place a new order', owner: 'Order', command: 'PlaceOrder', on: 'instance', from: null, arguments: { customerId: id('c1') }, missing: ['lines', 'shippingAddress'], generated: ['commandId'] }] } },
        { list: { on: { entity: 'Order' }, expect: [{ operation: 'Place a new order', on: 'new', missing: ['customerId', 'lines', 'shippingAddress'], generated: ['commandId'] }] } },
        {
            list: {
                on: key('Payment', 'b1'),
                expect: [
                    { operation: 'Capture a payment', on: 'instance', from: key('Payment', 'b1'), arguments: { paymentId: id('b1') }, missing: [], outcome: 'accepted', issuedBy: null },
                    { operation: 'Refund a captured payment', on: 'instance', outcome: 'rejected', rejection: { kind: 'not-in-state' } },
                    { operation: 'Handle payment failure', on: 'instance', outcome: 'accepted', issuedBy: [{ reaction: 'HandleFailureOnPaymentFailed' }] },
                    { operation: 'Notify customer of refund', on: 'instance', outcome: 'accepted', issuedBy: [{ reaction: 'NotifyCustomerOnPaymentRefunded' }] },
                    { operation: 'Process payment for an order', on: 'new', missing: ['orderId', 'method'] },
                ],
            },
        },
        { list: { on: P1, expect: [] } },
    ],
    then: { steps: [], agenda: [] },
});

add({
    id: '2.29-a-card-lists-what-cannot-run-too',
    title: 'A gizmo’s card lists an operation that runs only from a card, one that cannot run, and its class’s creation; a command with two handlers is listed in both places, not executable, its handlers named',
    rules: ['R2.17', 'R2.6', 'R2.3'],
    codes: ['OPS-N02'],
    model: 'lab',
    given: { add: [{ $entity: 'Gizmo', $context: 'Core', $id: id('91'), label: 'first', status: 'fresh' }, { $entity: 'Widget', $context: 'Core', $id: id('92'), name: 'w', size: 1, tag: 'plain' }] },
    when: [
        {
            list: {
                on: key('Gizmo', '91', 'Core'),
                expect: [
                    { operation: 'Rename a gizmo', command: 'RenameGizmo', on: 'instance', from: key('Gizmo', '91', 'Core'), missing: ['label'], generated: ['commandId'], class: 'executable', codes: ['OPS-W03'] },
                    { operation: 'Twice on a gizmo', on: 'instance', from: key('Gizmo', '91', 'Core'), outcome: 'not-executable', class: 'not executable', handlers: ['Widget."Twice on a widget"', 'Gizmo."Twice on a gizmo"'] },
                    { operation: 'Make a gizmo', on: 'new', missing: ['label'], codes: ['OPS-D03'] },
                ],
            },
        },
        { list: { on: { entity: 'Gizmo', context: 'Core' }, expect: [{ operation: 'Make a gizmo', on: 'new', missing: ['label'] }] } },
        {
            list: {
                on: key('Widget', '92', 'Core'),
                expect: [
                    { operation: 'Count widgets', on: 'instance', outcome: 'not-executable' },
                    { operation: 'Weigh a widget', on: 'instance', outcome: 'not-executable' },
                    { operation: 'Link a widget', on: 'instance', outcome: 'not-executable' },
                    { operation: 'Paint a widget', on: 'instance', outcome: 'not-executable' },
                    { operation: 'Copy a catalog item', on: 'instance', outcome: 'not-executable' },
                    { operation: 'Probe a widget', on: 'instance', outcome: 'not-executable' },
                    { operation: 'Twice on a widget', owner: 'Widget', on: 'instance', from: key('Widget', '92', 'Core'), outcome: 'not-executable', class: 'not executable', handlers: ['Widget."Twice on a widget"', 'Gizmo."Twice on a gizmo"'] },
                    { operation: 'Twice on a gizmo', owner: 'Gizmo', on: 'instance', from: null, arguments: { widgetId: id('92') }, outcome: 'not-executable', class: 'not executable', handlers: ['Widget."Twice on a widget"', 'Gizmo."Twice on a gizmo"'] },
                    { operation: 'Make a widget', on: 'new' },
                    { operation: 'Clone a widget', on: 'new' },
                ],
            },
        },
    ],
    then: { steps: [] },
});

add({
    id: '2.30-trying-changes-nothing',
    title: 'Trying a command returns the step it would append and changes nothing; applying it next gives the same step, identities included',
    rules: ['R2.18', 'R1.8'],
    model: 'orders',
    given: ordersGiven(O1('draft')),
    when: [
        {
            try: {
                command: 'ConfirmOrder',
                operation: 'Confirm an order after payment',
                arguments: { orderId: id('d1') },
                expect: { step: { step: 1, kind: 'command', outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'paymentMustBeCaptured', unknown: true, unresolved: ['Payment'] }, events: [] }, agenda: [], offers: [{ precondition: 'paymentMustBeCaptured', operations: ['Process payment for an order'] }] },
            },
        },
        { expect: { steps: [], agenda: [], clock: T0 } },
        { try: { ...placeOrder().invoke, expect: { step: { step: 1, outcome: 'accepted', created: ['Order:?O', 'OrderLine:?L'] }, agenda: [] } } },
        // the given state holds order d1: the trial adds nothing, the invocation one
        { expect: { steps: [], state: [{ count: { entity: 'Order', is: 1 } }] } },
        placeOrder(),
    ],
    then: { steps: [{ step: 1, outcome: 'accepted', created: ['Order:?O', 'OrderLine:?L'] }], state: [{ count: { entity: 'Order', is: 2 } }], clock: T0 },
});

add({
    id: '2.31-trying-an-accepted-command',
    title: 'Trying a confirmation that would be accepted returns its step and the reaction it would put on the agenda; nothing is put there',
    rules: ['R2.18', 'R6.8'],
    model: 'orders',
    given: ordersGiven(O1('draft'), Y1('captured')),
    when: [
        {
            try: {
                command: 'ConfirmOrder',
                operation: 'Confirm an order after payment',
                arguments: { orderId: id('d1') },
                expect: {
                    step: { step: 1, outcome: 'accepted', transitions: [tr('OrderLifecycle', 'draft', 'confirmed')], events: [{ name: 'OrderConfirmed', payload: { orderId: id('d1'), confirmedAt: T0 } }] },
                    agenda: [{ kind: 'command', command: 'NotifyOrderConfirmation', arguments: { orderId: id('d1') }, due: T0, causedBy: { step: 1 } }],
                },
            },
        },
        { expect: { steps: [], agenda: [], state: [{ instance: O, slots: { status: 'draft', confirmedAt: null } }] } },
        { invoke: { command: 'ConfirmOrder', operation: 'Confirm an order after payment', arguments: { orderId: id('d1') } } },
    ],
    then: { steps: [{ step: 1, outcome: 'accepted', transitions: [tr('OrderLifecycle', 'draft', 'confirmed')] }], agenda: [{ kind: 'command', command: 'NotifyOrderConfirmation' }] },
});

add({
    id: '2.32-offers-as-card-actions',
    title: 'Each offered operation comes with the instance it acts on, the fields already filled and those missing',
    rules: ['R2.19', 'R2.15'],
    model: 'orders',
    given: ordersGiven(O1('draft')),
    when: [
        { invoke: { command: 'ConfirmOrder', operation: 'Confirm an order after payment', arguments: { orderId: id('d1') } } },
        { invoke: { command: 'ProcessPayment', operation: 'Process payment for an order', arguments: { orderId: id('d1'), method: 'creditCard' } } },
        { expect: { steps: [{ step: 1 }, { step: 2, outcome: 'accepted', about: 'Payment:?Y' }] } },
        { invoke: { command: 'ConfirmOrder', operation: 'Confirm an order after payment', arguments: { orderId: id('d1') } } },
    ],
    then: {
        steps: [
            { step: 1, outcome: 'rejected', offers: [{ precondition: 'paymentMustBeCaptured', operations: ['Process payment for an order'], actions: [{ operation: 'Process payment for an order', command: 'ProcessPayment', about: null, arguments: { orderId: id('d1') }, missing: ['method'] }] }] },
            { step: 2, outcome: 'accepted' },
            { step: 3, outcome: 'rejected', offers: [{ precondition: 'paymentMustBeCaptured', operations: ['Capture a payment'], actions: [{ operation: 'Capture a payment', command: 'CapturePayment', about: 'Payment:?Y', arguments: { paymentId: '?Y' }, missing: [] }] }] },
        ],
    },
});

add({
    id: '2.33-a-card-lists-an-evaluation',
    title: 'A rack’s card lists its command operation, then its safe query with its value; a bin’s card its own operation',
    rules: ['R2.17', 'R2.14'],
    model: 'storage',
    given: { add: [rack('a3', bin('b1', 'open', 'closed'))] },
    when: [
        {
            list: {
                on: key('Rack', 'a3'),
                expect: [
                    { operation: 'Close a rack', command: 'CloseRack', on: 'instance', from: key('Rack', 'a3'), arguments: { rackId: id('a3') }, missing: [], outcome: 'accepted', codes: ['OPS-W13'] },
                    { operation: 'binCount', command: null, on: 'instance', missing: [], value: 1 },
                ],
            },
        },
        { list: { on: key('Bin', 'b1'), expect: [{ operation: 'Close a bin', command: 'CloseBin', on: 'instance', from: key('Bin', 'b1'), arguments: { binId: id('b1') }, missing: [], outcome: 'accepted' }] } },
    ],
    then: { steps: [] },
});

add({
    id: '2.34-a-drawn-command-identity',
    title: 'Invoked without its commandId, a command gets a drawn one, recorded in the step; two drawn identities make two commands, not a repetition; a replay gives them again',
    rules: ['R2.20', 'R2.14', 'R1.8', 'R12.8'],
    model: 'counters',
    given: { add: [C1()] },
    when: [
        { invoke: { command: 'Increment', operation: 'Increment', arguments: { counterNumber: 1 } } },
        { invoke: { command: 'Increment', operation: 'Increment', arguments: { counterNumber: 1 } } },
        { replay: {} },
    ],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', command: { name: 'Increment', arguments: { commandId: '?K1', counterNumber: 1 } }, defects: [{ code: 'OPS-D10' }] },
            { step: 2, outcome: 'accepted', command: { name: 'Increment', arguments: { commandId: '?K2', counterNumber: 1 } }, defects: [{ code: 'OPS-D10' }] },
        ],
        distinct: [['?K1', '?K2']],
        messages: [],
    },
});

add({
    id: '2.35-the-latest-of-several',
    title: 'A claim assessed twice is settled on its latest assessment: refused while the latest is rejected, accepted once a new one approves it',
    rules: ['R2.7', 'R2.8'],
    codes: ['OPS-W04'],
    model: 'claims',
    given: { add: [{ $entity: 'Claim', $id: id('c5'), holder: 'Holder One', status: 'open' }] },
    when: [
        { report: {} },
        { invoke: { command: 'AssessClaim', operation: 'Assess a claim', arguments: { claimId: id('c5'), verdict: 'approved' } } },
        { invoke: { command: 'AssessClaim', operation: 'Assess a claim', arguments: { claimId: id('c5'), verdict: 'rejected' } } },
        { invoke: { command: 'SettleClaim', operation: 'Settle a claim', arguments: { claimId: id('c5') } } },
        { invoke: { command: 'AssessClaim', operation: 'Assess a claim', arguments: { claimId: id('c5'), verdict: 'approved' } } },
        { invoke: { command: 'SettleClaim', operation: 'Settle a claim', arguments: { claimId: id('c5') } } },
    ],
    then: {
        report: [{ element: op('Claim', 'Settle a claim'), class: 'executable', codes: ['OPS-W04'] }],
        steps: [
            { step: 1, outcome: 'accepted', created: ['Assessment:?A1'] },
            { step: 2, outcome: 'accepted', created: ['Assessment:?A2'] },
            { step: 3, outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'approved', reason: 'A claim is settled on an approved assessment' } },
            { step: 4, outcome: 'accepted', created: ['Assessment:?A3'] },
            { step: 5, outcome: 'accepted', transitions: [tr('ClaimLifecycle', 'open', 'settled')] },
        ],
    },
});

add({
    id: '2.36-a-target-through-a-resolves-chain',
    title: 'An operation of Holder reaches its target through its own chain: the policy, then the policy’s holder; reversed, the chain finds nothing (OPS-D09)',
    rules: ['R2.2', 'R2.5', 'R2.7', 'R2.9'],
    codes: ['OPS-D09'],
    model: 'cover',
    given: {
        add: [
            { $entity: 'Holder', $id: id('a8'), name: 'Holder One', notified: false },
            { $entity: 'Holder', $id: id('a7'), name: 'Holder Two', notified: false },
            { $entity: 'Policy', $id: id('a9'), label: 'home', holder: ref('Holder', 'a8') },
        ],
    },
    when: [
        { report: {} },
        { invoke: { command: 'NotifyPolicyHolder', operation: 'Notify the holder of a policy', arguments: { policyId: id('a9') } } },
        { invoke: { command: 'NotifyPolicyHolder', operation: 'Notify the holder of a policy', arguments: { policyId: id('aa') } } },
        { invoke: { command: 'NotifyPolicyHolder', operation: 'Notify the holder of a policy', from: key('Holder', 'a7'), arguments: { policyId: id('a9') } } },
        { invoke: { command: 'NotifyHolderReversed', operation: 'Notify the holder, clauses reversed', arguments: { policyId: id('a9') } } },
    ],
    then: {
        report: [
            { element: op('Holder', 'Notify the holder of a policy'), class: 'executable', codes: [] },
            { element: op('Holder', 'Notify the holder, clauses reversed'), class: 'executable', codes: ['OPS-D09'] },
        ],
        steps: [
            { step: 1, outcome: 'accepted', about: key('Holder', 'a8'), changes: [{ target: key('Holder', 'a8'), path: 'notified', from: false, to: true }], events: [{ name: 'HolderNotified', payload: { holderId: id('a8') } }] },
            { step: 2, outcome: 'rejected', rejection: { kind: 'not-found', reason: `No Policy with identity ${id('aa')}` } },
            { step: 3, outcome: 'rejected', rejection: { kind: 'malformed' } },
            { step: 4, outcome: 'rejected', rejection: { kind: 'not-found', reason: 'No Holder from Policy' } },
        ],
        state: [{ instance: key('Holder', 'a7'), slots: { notified: false } }],
    },
});

add({
    id: '2.37-which-fields-designate',
    title: 'venueCode designates the venue whose identity is code; a plain name field designates no source named by a name; slotId designates the booking only where the operation resolves it from that field',
    rules: ['R2.5', 'R2.17', 'R2.1'],
    codes: ['OPS-W03'],
    model: 'venues',
    given: {
        add: [
            { $entity: 'Venue', $id: 'C-1', name: 'Old name' },
            { $entity: 'Source', $id: 'register-1', location: 'archive room' },
            { $entity: 'Booking', $id: id('f1'), places: 0 },
        ],
    },
    when: [
        { report: {} },
        { list: { on: 'Venue:C-1', expect: [{ operation: 'Rename a venue', on: 'instance', from: 'Venue:C-1', arguments: { venueCode: 'C-1' }, missing: ['name'] }, { operation: 'Assign a booking to a venue', owner: 'Booking', on: 'instance', from: null, arguments: { venueCode: 'C-1' }, missing: ['bookingId'] }] } },
        { list: { on: 'Source:register-1', expect: [] } },
        {
            list: {
                on: key('Booking', 'f1'),
                expect: [
                    { operation: 'Size a booking', on: 'instance', from: key('Booking', 'f1'), arguments: { slotId: id('f1') }, missing: ['places'] },
                    { operation: 'Reset a booking', on: 'instance', from: key('Booking', 'f1'), missing: ['slotId'], codes: ['OPS-W03'] },
                    { operation: 'Assign a booking to a venue', on: 'instance', from: key('Booking', 'f1'), arguments: { bookingId: id('f1') }, missing: ['venueCode'] },
                ],
            },
        },
        { invoke: { command: 'SizeBooking', operation: 'Size a booking', from: key('Booking', 'f1'), arguments: { places: 7 } } },
        { invoke: { command: 'RenameVenue', operation: 'Rename a venue', arguments: { venueCode: 'C-1', name: 'New name' } } },
    ],
    then: {
        report: [
            { element: op('Venue', 'Rename a venue'), class: 'executable', codes: [] },
            { element: op('Booking', 'Size a booking'), class: 'executable', codes: [] },
            { element: op('Booking', 'Reset a booking'), class: 'executable', codes: ['OPS-W03'] },
        ],
        steps: [
            { step: 1, outcome: 'accepted', about: key('Booking', 'f1'), command: { name: 'SizeBooking', arguments: { slotId: id('f1'), places: 7 } }, changes: [{ target: key('Booking', 'f1'), path: 'places', from: 0, to: 7 }] },
            { step: 2, outcome: 'accepted', about: 'Venue:C-1', changes: [{ target: 'Venue:C-1', path: 'name', from: 'Old name', to: 'New name' }] },
        ],
    },
});

add({
    id: '2.38-a-target-the-reader-gives',
    title: 'On a venue’s card, a booking’s operation that names the venue is listed undecided until the reader names the booking; invoked so, it runs',
    rules: ['R2.17', 'R2.18', 'R2.5'],
    model: 'venues',
    given: { add: [{ $entity: 'Venue', $id: 'C-1', name: 'Old name' }, { $entity: 'Booking', $id: id('f1'), places: 0, venueCode: null }] },
    when: [
        {
            list: {
                on: 'Venue:C-1',
                expect: [
                    { operation: 'Rename a venue', on: 'instance', from: 'Venue:C-1' },
                    { operation: 'Assign a booking to a venue', owner: 'Booking', command: 'AssignBooking', on: 'instance', from: null, arguments: { venueCode: 'C-1' }, missing: ['bookingId'], outcome: 'undecided', undecided: ['bookingId'] },
                ],
            },
        },
        { invoke: { command: 'AssignBooking', operation: 'Assign a booking to a venue', arguments: { venueCode: 'C-1', bookingId: id('f1') } } },
    ],
    then: { steps: [{ step: 1, outcome: 'accepted', about: key('Booking', 'f1'), changes: [{ target: key('Booking', 'f1'), path: 'venueCode', from: null, to: 'C-1' }] }] },
});

// ---- §3 Effects ---------------------------------------------------------------

const K = (tag, owner, amount, status = 'open', note = null, currency = 'EUR') => ({ $entity: 'Account', $id: id(tag), owner, balance: { value: amount, currency }, overdraft: 0, status, note });
const KK = tag => key('Account', tag);
const accountsRun = { options: { horizon: '2026-12-31T00:00:00Z', disabledRecurringEvents: ['MonthlyFee'] } };

add({
    id: '3.01-names-and-a-call-that-issues-a-command',
    title: 'Withdraw reads the command as `command` and by its name, the target’s fields bare; its call to Ledger.RecordEntry is a later step',
    rules: ['R3.1', 'R3.4', 'R3.11', 'R2.2'],
    model: 'accounts',
    given: { add: [K('81', 'Owner One', 100)], run: accountsRun },
    when: [{ invoke: { command: 'Withdraw', operation: 'Withdraw', arguments: { commandId: id('e31'), accountId: id('81'), amount: { value: 30, currency: 'EUR' } } } }, { expect: { agenda: [{ kind: 'command', command: 'RecordEntry', arguments: { commandId: '?R', accountId: id('81'), amount: 30 }, due: T0, causedBy: { step: 1 } }] } }, { next: {} }],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', changes: [{ target: KK('81'), path: 'balance', from: { value: 100, currency: 'EUR' }, to: { value: 70, currency: 'EUR' } }], events: [{ name: 'Withdrawn', payload: { accountId: id('81') } }] },
            { step: 2, outcome: 'accepted', operation: 'Record an entry', command: { name: 'RecordEntry', arguments: { commandId: '?R' } }, causedBy: { step: 1 }, created: ['LedgerEntry:?E'] },
        ],
        state: [{ instance: 'LedgerEntry:?E', slots: { accountId: id('81'), amount: 30 } }],
    },
});

add({
    id: '3.02-not-enough-funds',
    title: 'A precondition comparing the balance with the command’s amount',
    rules: ['R3.1', 'R2.8'],
    model: 'accounts',
    given: { add: [K('81', 'Owner One', 100)], run: accountsRun },
    when: [{ invoke: { command: 'Withdraw', operation: 'Withdraw', arguments: { commandId: id('e31'), accountId: id('81'), amount: { value: 500, currency: 'EUR' } } } }],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'enoughFunds', reason: 'Not enough funds' } }], agenda: [] },
});

add({
    id: '3.03-value-operation',
    title: 'Deposit adds amounts through the value operation Amount.add; in another currency the callee refuses',
    rules: ['R3.8', 'R3.9', 'R3.1'],
    model: 'accounts',
    given: { add: [K('81', 'Owner One', 100)], run: accountsRun },
    when: [
        { invoke: { command: 'Deposit', operation: 'Deposit', arguments: { commandId: id('e32'), accountId: id('81'), amount: { value: 20, currency: 'EUR' } } } },
        { invoke: { command: 'Deposit', operation: 'Deposit', arguments: { commandId: id('e33'), accountId: id('81'), amount: { value: 20, currency: 'USD' } } } },
    ],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', changes: [{ target: KK('81'), path: 'balance', from: { value: 100, currency: 'EUR' }, to: { value: 120, currency: 'EUR' } }] },
            { step: 2, outcome: 'rejected', rejection: { kind: 'callee', reasonMentions: ['Cannot add amounts in different currencies'] } },
        ],
        state: [{ instance: KK('81'), slots: { balance: { value: 120, currency: 'EUR' } } }],
    },
});

add({
    id: '3.04-clause-order',
    title: 'Within one sets block the assignments see the state before it; the next block sees the first',
    rules: ['R3.2'],
    model: 'counters',
    given: { add: [C1({ value: 0 })] },
    when: [{ invoke: { command: 'Swap', operation: 'Swap', arguments: { commandId: id('e34'), counterNumber: 1 } } }],
    then: { steps: [{ step: 1, outcome: 'accepted', changes: [{ target: CK, path: 'a', from: 1, to: 2 }, { target: CK, path: 'b', from: 2, to: 1 }, { target: CK, path: 'value', from: 0, to: 2 }] }] },
});

const calcCase = (suffix, title, rules, evaluations) =>
    add({ id: `3.05-expressions-${suffix}`, title, rules: ['R3.4', ...rules], model: 'calc', given: {}, when: evaluations.map(([operation, args, returns]) => ({ evaluate: { operation: `Calculator.${operation}`, arguments: args, expect: { returns } } })), then: { steps: [] } });
const readings = (...vs) => vs.map(v => ({ v }));
calcCase('logic-and-quantifiers', 'Three-valued logic, count without nulls, quantifiers that select as SQL does, the literal null', [], [
    ['countPresent', { rs: readings(1, null, 12) }, 2],
    ['sizeOf', { rs: readings(1, null, 12) }, 3],
    ['anyHigh', { rs: readings(null, null) }, false],
    ['anyHigh', { rs: readings(null, 12) }, true],
    ['allHigh', { rs: readings(12, null) }, null],
    ['allHigh', { rs: readings(12, 3) }, false],
    ['allHigh', { rs: [] }, true],
    ['isMissing', { r: { v: null } }, true],
    ['isMissing', { r: { v: 2 } }, false],
    ['both', { a: false, b: null }, false],
    ['both', { a: true, b: null }, null],
    ['either', { a: true, b: null }, true],
    ['blank', { t: '' }, true],
    ['appendOne', { xs: [3] }, [3, 1]],
]);
calcCase('equality', 'An instance equals its identity value; a number never equals a text', [], [
    ['isThing', { t: ref('Thing', '61'), i: id('61') }, true],
    ['isThing', { t: ref('Thing', '61'), i: id('62') }, false],
    ['sameText', { n: 214, t: '214' }, null],
]);
calcCase('time-measures-decimals', 'Calendar months, business days, measures, decimals at scale six', [], [
    ['nextMonth', { d: '2026-01-31' }, '2026-02-28'],
    ['threeBusinessDays', { d: '2026-03-06' }, '2026-03-11'],
    ['total', { ms: [] }, money(0)],
    ['total', { ms: [money(10), money(5)] }, money(15)],
    ['total', { ms: [money(10), money(5, 'USD')] }, null],
    ['ratio', { a: money(10), b: money(4) }, 2.5],
    ['perUnit', { n: 2, m: money(4) }, null],
    ['double', { m: money(3) }, money(6)],
    ['third', { x: 1 }, 0.333333],
]);

add({
    id: '3.06-not-held-in-a-precondition',
    title: 'A precondition that reads a slot the generation leaves out refuses, naming the binding',
    rules: ['R3.4', 'R2.8', 'R1.3'],
    model: 'orders',
    given: { add: [(({ status, ...c }) => c)(customer('c1', 'active', 'Customer One')), product('a1', 'Desk lamp', 100, true, 10)] },
    when: [placeOrder()],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'customerMustBeActive', unknown: true, notHeld: ['Customer.status'] } }] },
});

add({
    id: '3.07-a-decimal-is-rounded-to-its-scale',
    title: 'A decimal assigned is rounded to six decimals, half away from zero',
    rules: ['R3.4'],
    model: 'counters',
    given: { add: [C1({ value: 1 })] },
    when: [{ invoke: { command: 'Divide', operation: 'Divide', arguments: { commandId: id('e35'), counterNumber: 1 } } }],
    then: { steps: [{ step: 1, outcome: 'accepted' }], state: [{ instance: CK, slots: { ratio: 0.333333 }, exact: true }] },
});

add({
    id: '3.08-creation-identity-and-defaults',
    title: 'An integer identity is one more than the largest held; unassigned slots take their default',
    rules: ['R3.5'],
    model: 'counters',
    given: { add: [C1()] },
    when: [{ invoke: { command: 'CreateCounter', operation: 'Create a counter', arguments: { commandId: id('e36'), label: 'second' } } }],
    then: { steps: [{ step: 1, outcome: 'accepted', created: [key('Counter', 2)], events: [{ name: 'CounterCreated', payload: { number: 2 } }] }], state: [{ instance: key('Counter', 2), slots: { label: 'second', value: 0, a: 0, b: 0, ratio: 0, seal: null } }] },
});

add({
    id: '3.09-labelled-defaults',
    title: 'A required slot a creation leaves unassigned gets a value labelled as a default; an identity it cannot generate too',
    rules: ['R3.5'],
    codes: ['OPS-S03', 'OPS-S04'],
    model: 'lab',
    given: {},
    when: [{ invoke: { command: 'MakeWidget', operation: 'Make a widget', arguments: { commandId: id('e37'), name: 'w' } } }, { invoke: { command: 'IssueCode', operation: 'Issue a code', arguments: { commandId: id('e38') } } }],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', created: ['Core.Widget:?W'], changes: [{ target: 'Core.Widget:?W', path: 'size', by: 'default' }, { target: 'Core.Widget:?W', path: 'tag', by: 'default' }] },
            { step: 2, outcome: 'accepted', created: ['Core.Code:?K'] },
        ],
    },
});

add({
    id: '3.10-immutable-field',
    title: 'Writing an immutable field of an existing instance is refused',
    rules: ['R3.6', 'R5.4'],
    model: 'counters',
    given: { add: [C1()] },
    when: [{ invoke: { command: 'SealCounter', operation: 'Seal', arguments: { commandId: id('e39'), counterNumber: 1, seal: 'gold' } } }],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'constraint', field: 'seal', constraint: 'immutable' } }], state: [{ instance: CK, slots: { seal: null } }] },
});

add({
    id: '3.11-repository-finder',
    title: 'A precondition reads the derived finder of a repository',
    rules: ['R3.9'],
    model: 'accounts',
    given: { add: [K('81', 'Owner One', 100)], run: accountsRun },
    when: [
        { invoke: { command: 'OpenAccount', operation: 'Open an account', arguments: { commandId: id('e3a'), owner: 'Owner One' } } },
        { invoke: { command: 'OpenAccount', operation: 'Open an account', arguments: { commandId: id('e3b'), owner: 'Owner Four' } } },
    ],
    then: {
        steps: [
            { step: 1, outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'oneAccountPerOwner', reason: 'An owner holds one account' } },
            { step: 2, outcome: 'accepted', created: ['Account:?A'], transitions: [tr('AccountLifecycle', '[*]', 'open')] },
        ],
        state: [{ instance: 'Account:?A', slots: { owner: 'Owner Four', balance: { value: 0, currency: 'EUR' }, status: 'open' } }],
    },
});

add({
    id: '3.12-inline-call-depth',
    title: 'An operation that calls itself without end is refused beyond the inline call depth',
    rules: ['R3.9'],
    model: 'accounts',
    given: { add: [K('81', 'Owner One', 100)], run: accountsRun },
    when: [{ invoke: { command: 'Cascade', operation: 'Cascade', arguments: { accountId: id('81') } } }],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'callee' } }], state: [{ instance: KK('81'), slots: { overdraft: 0 } }] },
});

add({
    id: '3.13-inline-callee-events-and-transitions',
    title: 'The callee’s transition applies on its return; events keep the order of the clauses that raised them',
    rules: ['R3.12', 'R4.8'],
    model: 'accounts',
    given: { add: [K('81', 'Owner One', 100)], run: accountsRun },
    when: [{ invoke: { command: 'SettleAccount', operation: 'Settle', arguments: { accountId: id('81') } } }],
    then: { steps: [{ step: 1, outcome: 'accepted', transitions: [tr('AccountLifecycle', 'open', 'frozen')], events: [{ name: 'SettlementStarted' }, { name: 'FrozenNow' }, { name: 'Settled' }] }] },
});

add({
    id: '3.14-stub-and-undeclared-call',
    title: 'A notification runs the default stub of an SPI operation and records a call to a module the model does not contain',
    rules: ['R3.9', 'R3.10', 'R4.5', 'R11.6', 'R11.7'],
    operations: ['Notify customer when order is confirmed', 'notifyCustomer'],
    codes: ['OPS-S01', 'OPS-S02'],
    model: 'orders',
    given: ordersGiven(O1('confirmed'), Y1('captured')),
    when: [{ invoke: { command: 'NotifyOrderConfirmation', operation: 'Notify customer when order is confirmed', arguments: { orderId: id('d1') } } }],
    then: {
        steps: [{ step: 1, outcome: 'accepted', transitions: [], changes: [], calls: [notify('c1', 'Your order has been confirmed'), { target: 'Shipping.PrepareShipment', arguments: { orderId: id('d1') }, stub: null }], events: [{ name: 'OrderConfirmationNotified', payload: { orderId: id('d1') } }] }],
        agenda: [],
        stubs: [{ operation: 'NotificationService.notifyCustomer', author: 'default' }],
    },
});

add({
    id: '3.15-a-declared-scale-after-D24',
    title: 'After D24: a decimal declared with two decimals is rounded to two',
    rules: ['R3.4'],
    applies: { after: 'D24' },
    model: 'counters-scaled',
    given: { add: [C1({ value: 1 })] },
    when: [{ invoke: { command: 'Divide', operation: 'Divide', arguments: { commandId: id('e35'), counterNumber: 1 } } }],
    then: { steps: [{ step: 1, outcome: 'accepted' }], state: [{ instance: CK, slots: { ratio: 0.33 }, exact: true }] },
});

add({
    id: '3.16-a-bare-enum-member-assigned',
    title: '`open` and `closed` belong to two enums: assigned to a field, each is read as a member of that field’s enum',
    rules: ['R3.1'],
    model: 'storage',
    given: { add: [rack('a3', bin('b1', 'open', 'closed'))] },
    when: [{ report: {} }, { invoke: { command: 'CloseBin', operation: 'Close a bin', arguments: { binId: id('b1') } } }],
    then: {
        report: [{ element: op('Bin', 'Close a bin'), class: 'executable', codes: [] }],
        steps: [{ step: 1, outcome: 'accepted', changes: [{ target: key('Bin', 'b1'), path: 'status', from: 'open', to: 'closed' }, { target: key('Bin', 'b1'), path: 'lid', from: 'closed', to: 'open' }], events: [{ name: 'BinClosed', payload: { binId: id('b1'), lid: 'open' } }] }],
    },
});

add({
    id: '3.17-a-derived-collection-name-in-a-body',
    title: 'A precondition reads a child collection that has no reference under its derived name, reported as a rule would be',
    rules: ['R3.1', 'R5.10'],
    codes: ['OPS-W13'],
    model: 'storage',
    given: { add: [rack('a3', bin('b1', 'open', 'closed')), rack('a4')] },
    when: [
        { report: {} },
        { invoke: { command: 'CloseRack', operation: 'Close a rack', arguments: { rackId: id('a3') } } },
        { invoke: { command: 'CloseRack', operation: 'Close a rack', arguments: { rackId: id('a4') } } },
    ],
    then: {
        report: [{ element: op('Rack', 'Close a rack'), class: 'executable', codes: ['OPS-W13'] }],
        steps: [
            { step: 1, outcome: 'accepted', changes: [{ target: key('Rack', 'a3'), path: 'closed', from: false, to: true }] },
            { step: 2, outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'hasBins', reason: 'A rack without bins cannot be closed' } },
        ],
    },
});

add({
    id: '3.18-a-foreach-over-a-collection-the-creation-left-empty',
    title: 'A box the run opened holds its labels as an empty list; sealing it runs the foreach over no label',
    rules: ['R3.5', 'R3.7'],
    model: 'packing',
    given: {},
    when: [
        { invoke: { command: 'OpenBox', operation: 'Open a box', arguments: { commandId: id('e51'), name: 'Box one' } } },
        { expect: { steps: [{ step: 1, outcome: 'accepted', about: 'Box:?B' }] } },
        { invoke: { command: 'SealBox', operation: 'Seal the box', arguments: { boxId: '?B' } } },
    ],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', created: ['Box:?B'] },
            { step: 2, outcome: 'accepted', changes: [{ target: 'Box:?B', path: 'sealed', from: false, to: true }], calls: [] },
        ],
        state: [{ instance: 'Box:?B', slots: { labels: [], sealed: true } }],
    },
});

const { lines: _lines, ...orderWithoutLines } = O1('confirmed');
add({
    id: '3.19-a-foreach-over-a-collection-not-held',
    title: 'Cancelling an order whose lines the generation leaves out: the restock cannot iterate them, and the step is refused, not found and unknown, changing nothing',
    rules: ['R3.7', 'R1.3'],
    model: 'orders',
    given: ordersGiven(orderWithoutLines),
    when: [{ invoke: { command: 'CancelOrder', operation: 'Cancel an order', arguments: { orderId: id('d1'), reason: 'changed mind' } } }],
    then: {
        steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'not-found', unknown: true, reasonMentions: ['lines', 'not held'] }, events: [] }],
        state: [{ instance: O, slots: { status: 'confirmed' } }, { instance: P1, slots: { stockQuantity: 10 } }],
    },
});

// ---- §4 State machines (workflow) ---------------------------------------------

const D = (tag, status, extra = {}) => ({ $entity: 'Doc', $id: id(tag), title: `doc ${tag}`, status, visibility: 'hidden', score: 0, ...extra });
const DK = tag => key('Doc', tag);
const docCmd = (command, operation, tag) => ({ invoke: { command, operation, arguments: { docId: id(tag) } } });

add({
    id: '4.01-two-machines',
    title: 'Publishing takes a transition in each machine the operation takes part in',
    rules: ['R4.1', 'R4.8'],
    model: 'workflow',
    given: { add: [D('51', 'approved')] },
    when: [docCmd('PublishDoc', 'Publish', '51')],
    then: { steps: [{ step: 1, outcome: 'accepted', transitions: [tr('DocLifecycle', 'approved', 'archived'), tr('DocVisibility', 'hidden', 'shown')] }], state: [{ instance: DK('51'), slots: { status: 'archived', visibility: 'shown' } }] },
});

add({
    id: '4.02-one-machine-without-candidate',
    title: 'When one machine has no transition from its state, the whole step is refused',
    rules: ['R4.8', 'R4.2'],
    model: 'workflow',
    given: { add: [D('51', 'approved', { visibility: 'shown' })] },
    when: [docCmd('PublishDoc', 'Publish', '51')],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'not-in-state', state: 'shown' } }], state: [{ instance: DK('51'), slots: { status: 'approved' } }] },
});

add({
    id: '4.03-not-in-state-before-preconditions',
    title: 'Shipping a draft order is refused by the machine, whatever its preconditions say',
    rules: ['R4.2', 'R2.2', 'R2.9'],
    model: 'orders',
    given: ordersGiven(O1('draft')),
    when: [{ invoke: { command: 'ShipOrder', operation: 'Ship a confirmed order', arguments: { orderId: id('d1') } } }],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'not-in-state', state: 'draft', reason: 'Ship a confirmed order is not possible from draft; it is from confirmed' } }] },
});

add({
    id: '4.04-transition-preconditions-select',
    title: 'With a score of 3, only the transition to rejected holds',
    rules: ['R4.2'],
    model: 'workflow',
    given: { add: [D('51', 'review', { score: 3 })] },
    when: [docCmd('DecideDoc', 'Decide', '51')],
    then: { steps: [{ step: 1, outcome: 'accepted', transitions: [tr('DocLifecycle', 'review', 'rejected')], defects: [] }] },
});

add({
    id: '4.05-the-assigned-literal-chooses',
    title: 'With a score of 6 both transitions hold; the state the operation assigns chooses',
    rules: ['R4.2'],
    model: 'workflow',
    given: { add: [D('51', 'review', { score: 6 })] },
    when: [docCmd('DecideDoc', 'Decide', '51')],
    then: { steps: [{ step: 1, outcome: 'accepted', transitions: [tr('DocLifecycle', 'review', 'rejected')], defects: [] }] },
});

add({
    id: '4.06-the-transition-wins',
    title: 'With a score of 9 only approved holds; the assignment of rejected is not applied (OPS-D01)',
    rules: ['R4.4'],
    codes: ['OPS-D01'],
    model: 'workflow',
    given: { add: [D('51', 'review', { score: 9 })] },
    when: [docCmd('DecideDoc', 'Decide', '51')],
    then: { steps: [{ step: 1, outcome: 'accepted', transitions: [tr('DocLifecycle', 'review', 'approved')], defects: [{ code: 'OPS-D01' }] }], state: [{ instance: DK('51'), slots: { status: 'approved' } }] },
});

add({
    id: '4.07-several-candidates-first-declared',
    title: 'Two unguarded transitions from review: the first declared, with OPS-D07',
    rules: ['R4.2'],
    codes: ['OPS-D07'],
    model: 'workflow',
    given: { add: [D('51', 'review', { score: 6 })] },
    when: [docCmd('WeighDoc', 'Weigh', '51')],
    then: { steps: [{ step: 1, outcome: 'accepted', transitions: [tr('DocLifecycle', 'review', 'approved')], defects: [{ code: 'OPS-D07' }] }] },
});

add({
    id: '4.08-transition-precondition',
    title: 'Approving with a score of 2: the only candidate’s precondition fails',
    rules: ['R4.2', 'R2.9'],
    model: 'workflow',
    given: { add: [D('51', 'review', { score: 2 })] },
    when: [docCmd('ApproveDoc', 'Approve', '51')],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'transition-precondition', precondition: 'goodEnough', reason: 'A doc needs a score of 5 to be approved' } }] },
});

add({
    id: '4.09-creation-disagreeing-with-its-start-transition',
    title: 'Creating a doc with status review while its start transition goes to draft: draft, with OPS-D01',
    rules: ['R4.3', 'R4.4'],
    codes: ['OPS-D01'],
    model: 'workflow',
    given: {},
    when: [{ invoke: { command: 'CreateDoc', operation: 'Create a doc', arguments: { commandId: id('e41'), title: 'plan' } } }],
    then: { steps: [{ step: 1, outcome: 'accepted', created: ['Doc:?D'], transitions: [tr('DocLifecycle', '[*]', 'draft'), tr('DocVisibility', '[*]', 'hidden')], defects: [{ code: 'OPS-D01' }] }], state: [{ instance: 'Doc:?D', slots: { status: 'draft', visibility: 'hidden' } }] },
});

add({
    id: '4.10-state-field-written-outside-the-machine',
    title: 'An operation outside the machine assigns the state field: not applied (OPS-D02)',
    rules: ['R4.4', 'R4.5'],
    codes: ['OPS-D02'],
    model: 'workflow',
    given: { add: [D('51', 'draft')] },
    when: [docCmd('TouchDoc', 'Touch', '51')],
    then: { steps: [{ step: 1, outcome: 'accepted', transitions: [], defects: [{ code: 'OPS-D02' }] }], state: [{ instance: DK('51'), slots: { status: 'draft' } }] },
});

add({
    id: '4.11-created-outside-its-machine',
    title: 'A creation that names no start transition leaves the instance in what its state field holds',
    rules: ['R4.3', 'R3.5'],
    codes: ['OPS-D05'],
    model: 'workflow',
    given: {},
    when: [{ invoke: { command: 'WriteNote', operation: 'Write a note', arguments: { commandId: id('e42'), text: 'hello' } } }, { invoke: { command: 'DraftNote', operation: 'Draft a note', arguments: { commandId: id('e43'), text: 'world' } } }],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', created: ['Note:?N1'], transitions: [] },
            { step: 2, outcome: 'accepted', created: ['Note:?N2'], transitions: [tr('NoteLifecycle', '[*]', 'draft')] },
        ],
        state: [{ instance: 'Note:?N1', slots: { status: 'draft' } }, { instance: 'Note:?N2', slots: { status: 'draft' } }],
    },
});

add({
    id: '4.12-operation-outside-the-machine-in-a-final-state',
    title: 'Notifying the delivery of a delivered order: the operation takes no part in the machine, the order stays delivered',
    rules: ['R4.5', 'R4.6'],
    operations: ['Notify customer of delivery'],
    model: 'orders',
    given: ordersGiven(O1('delivered')),
    when: [{ invoke: { command: 'NotifyOrderDelivery', operation: 'Notify customer of delivery', arguments: { orderId: id('d1') } } }, { invoke: { command: 'CancelOrder', operation: 'Cancel an order', arguments: { orderId: id('d1') } } }],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', transitions: [], calls: [notify('c1', 'Your order has been delivered')] },
            { step: 2, outcome: 'rejected', rejection: { kind: 'not-in-state', state: 'delivered' } },
        ],
        state: [{ instance: O, slots: { status: 'delivered' } }],
    },
});

add({
    id: '4.13-final-state-with-exits',
    title: 'A final state that the model leaves: its transition is taken',
    rules: ['R4.6'],
    codes: ['OPS-D06'],
    model: 'workflow',
    given: { add: [D('51', 'archived')] },
    when: [docCmd('SubmitDoc', 'Submit', '51')],
    then: { steps: [{ step: 1, outcome: 'accepted', transitions: [tr('DocLifecycle', 'archived', 'draft')] }] },
});

add({
    id: '4.14-instance-outside-its-machine',
    title: 'A doc whose state field holds no state: operations of the machine are refused, others run',
    rules: ['R4.7', 'R1.4'],
    model: 'workflow',
    given: { add: [D('51', null)] },
    when: [docCmd('SubmitDoc', 'Submit', '51'), docCmd('TouchDoc', 'Touch', '51')],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'not-in-state' } }, { step: 2, outcome: 'accepted', defects: [{ code: 'OPS-D02' }] }] },
});

add({
    id: '4.15-an-entity-with-two-machines',
    title: 'An article enters both its machines when written, and publishing and withdrawing take a transition in each',
    rules: ['R4.8', 'R4.3', 'R1.4'],
    model: 'publishing',
    given: {},
    when: [
        { invoke: { command: 'WriteArticle', operation: 'Write an article', arguments: { title: 'On tides' } } },
        { expect: { steps: [{ step: 1, outcome: 'accepted', about: 'Article:?R' }] } },
        { invoke: { command: 'SubmitArticle', operation: 'Submit an article', arguments: { articleId: '?R' } } },
        { invoke: { command: 'PublishArticle', operation: 'Publish an article', arguments: { articleId: '?R' } } },
        { invoke: { command: 'WithdrawArticle', operation: 'Withdraw an article', arguments: { articleId: '?R' } } },
    ],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', transitions: [tr('ArticleLifecycle', '[*]', 'draft'), tr('ArticleVisibility', '[*]', 'hidden')] },
            { step: 2, outcome: 'accepted', transitions: [tr('ArticleLifecycle', 'draft', 'review')] },
            { step: 3, outcome: 'accepted', transitions: [tr('ArticleLifecycle', 'review', 'published'), tr('ArticleVisibility', 'hidden', 'shown')] },
            { step: 4, outcome: 'accepted', transitions: [tr('ArticleLifecycle', 'published', 'review'), tr('ArticleVisibility', 'shown', 'hidden')] },
        ],
        state: [{ instance: 'Article:?R', slots: { status: 'review', visibility: 'hidden' } }],
    },
});

add({
    id: '4.16-a-second-machine-with-its-own-operations',
    title: 'Hiding and showing move the visibility machine alone; featuring takes both machines and is refused while the article is hidden',
    rules: ['R4.8', 'R4.2', 'R4.5'],
    model: 'publishing-own',
    given: { add: [{ $entity: 'Article', $id: id('a4'), title: 'On tides', status: 'published', visibility: 'shown' }] },
    when: [
        { invoke: { command: 'HideArticle', operation: 'Hide an article', arguments: { articleId: id('a4') } } },
        { invoke: { command: 'FeatureArticle', operation: 'Feature an article', arguments: { articleId: id('a4') } } },
        { invoke: { command: 'ShowArticle', operation: 'Show an article', arguments: { articleId: id('a4') } } },
        { invoke: { command: 'FeatureArticle', operation: 'Feature an article', arguments: { articleId: id('a4') } } },
    ],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', transitions: [tr('ArticleVisibility', 'shown', 'hidden')] },
            { step: 2, outcome: 'rejected', rejection: { kind: 'not-in-state', state: 'hidden' } },
            { step: 3, outcome: 'accepted', transitions: [tr('ArticleVisibility', 'hidden', 'shown')] },
            { step: 4, outcome: 'accepted', transitions: [tr('ArticleLifecycle', 'published', 'featured'), tr('ArticleVisibility', 'shown', 'shown')] },
        ],
        state: [{ instance: key('Article', 'a4'), slots: { status: 'featured', visibility: 'shown' } }],
    },
});

// ---- §5 Invariants and constraints -------------------------------------------

add({
    id: '5.01-an-edit-re-evaluates-through-references',
    title: 'Editing an order’s total re-evaluates its payment’s invariants as checks, which never refuse',
    rules: ['R5.1', 'R5.3', 'R5.8', 'R12.2'],
    model: 'orders',
    given: ordersGiven(O1('confirmed'), Y1('captured', { method: 'bankTransfer' })),
    when: [{ edit: { op: 'set', target: O, path: 'totalAmount', value: money(30) } }],
    then: {
        steps: [{ step: 1, kind: 'edit', patch: 0, transitions: [], events: [] }],
        checks: [
            { about: key('Payment', 'b1'), source: { kind: 'invariant', name: 'Payment.bankTransferMinimum' }, holds: false, enforcement: 'rejection' },
            { about: key('Payment', 'b1'), source: { kind: 'invariant', name: 'Payment.paymentMatchesOrder' }, holds: false, enforcement: 'rejection' },
        ],
    },
});

add({
    id: '5.02-rejection-level-invariant',
    title: 'A bank transfer for an order under 50 is refused by the payment’s invariant',
    rules: ['R5.3', 'R5.6', 'R5.2'],
    model: 'orders',
    given: ordersGiven(order('d3', 'draft', [line('f4', 'a1', 1, 30)])),
    when: [{ invoke: { command: 'ProcessPayment', operation: 'Process payment for an order', arguments: { orderId: id('d3'), method: 'bankTransfer' } } }],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'invariant', invariant: 'bankTransferMinimum', reason: 'Bank transfers require a minimum of 50' }, events: [], created: [] }], state: [{ count: { entity: 'Payment', is: 0 } }] },
});

add({
    id: '5.03-alert-level-invariant',
    title: 'An order of 12 000 is placed, with an alert and a failing check',
    rules: ['R5.6', 'R5.8'],
    model: 'orders',
    given: ordersGiven(),
    when: [placeOrder([lineRequest('a1', 120, 100)])],
    then: {
        steps: [{ step: 1, outcome: 'accepted', alerts: [{ invariant: 'maxOrderAmount', about: 'Order:?O' }] }],
        checks: [{ about: 'Order:?O', source: { kind: 'invariant', name: 'Order.maxOrderAmount' }, holds: false, enforcement: 'alert' }],
    },
});

const B = (tag, title, dueBack = null) => ({ $entity: 'Book', $id: id(tag), title, dueBack });
const M = (tag, name, email, joinedOn = '2026-01-10') => ({ $entity: 'Member', $id: id(tag), name, email, joinedOn });
const shelf = (...books) => ({ $entity: 'Shelf', $id: id('41'), label: 'A', books });
const loan = (tag, status, extra = {}) => ({ $entity: 'Loan', $id: id(tag), status, returnedAt: null, fee: 0, member: ref('Member', '31'), book: ref('Book', '21'), ...extra });

add({
    id: '5.04-state-invariant',
    title: 'Returning a book without setting its return instant breaks the invariant of the state returned',
    rules: ['R5.2', 'R5.6'],
    model: 'library',
    given: { add: [M('31', 'Member One', 'card-31'), shelf(B('21', 'A field guide')), loan('11', 'active')] },
    when: [{ invoke: { command: 'ReturnBook', operation: 'Return a book', arguments: { loanId: id('11') } } }],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'invariant', invariant: 'returnedAtSet', reason: 'returnedAtSet' } }], state: [{ instance: key('Loan', '11'), slots: { status: 'active' } }] },
});

add({
    id: '5.05-unique',
    title: 'A second member with the same e-mail is refused',
    rules: ['R5.4'],
    model: 'library',
    given: { add: [M('31', 'Member One', 'card-31')] },
    when: [{ invoke: { command: 'JoinLibrary', operation: 'Join the library', arguments: { commandId: id('e51'), name: 'Member Two', email: 'card-31' } } }],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'constraint', field: 'email', constraint: 'unique' } }] },
});

add({
    id: '5.06-future',
    title: 'A due date in the past breaks `future` when it is assigned',
    rules: ['R5.4'],
    model: 'library',
    given: { add: [shelf(B('21', 'A field guide'))] },
    when: [{ invoke: { command: 'RenewBook', operation: 'Renew a book', arguments: { bookId: id('21'), dueBack: '2026-03-01' } } }, { invoke: { command: 'RenewBook', operation: 'Renew a book', arguments: { bookId: id('21'), dueBack: '2026-04-01' } } }],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'constraint', field: 'dueBack', constraint: 'future' } }, { step: 2, outcome: 'accepted', changes: [{ target: key('Book', '21'), path: 'dueBack', from: null, to: '2026-04-01' }] }] },
});

add({
    id: '5.07-a-required-value-that-is-unknown',
    title: 'Lines in two currencies: the total is unknown, and a required slot cannot take it',
    rules: ['R5.4', 'R3.4'],
    model: 'orders',
    given: ordersGiven(),
    when: [placeOrder([lineRequest('a1', 2, 100), lineRequest('a1', 1, 100, 'USD')])],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'constraint', field: 'totalAmount', constraint: 'required' } }], state: [{ count: { entity: 'Order', is: 0 } }] },
});

add({
    id: '5.08-checks-unknown-holds-not-held-undecided',
    title: 'On a stored generation: an unknown invariant holds; one that reads a slot left out is not decided unless another operand decides it; a reference beyond the document gets no check',
    rules: ['R5.4', 'R5.5', 'R5.8', 'R1.3', 'R3.4'],
    model: 'orders',
    given: ordersGiven(
        O1('draft'),
        (({ method, ...p }) => p)(Y1('captured')),
        order('d3', 'draft', [line('f4', 'a1', 1, 30)]),
        (({ method, ...p }) => p)(payment('b3', 'd3', 'captured', { amount: 30 })),
        order('d2', 'draft', [line('f2', 'a1', 1, 100)], { customer: 'c8' }),
    ),
    when: [{ checks: {} }],
    then: {
        checks: [
            { about: O, source: { kind: 'invariant', name: 'Order.deliveryOnTime' }, holds: true, enforcement: 'alert' },
            { about: key('Payment', 'b1'), source: { kind: 'invariant', name: 'Payment.bankTransferMinimum' }, holds: true, enforcement: 'rejection' },
            { about: key('Payment', 'b3'), source: { kind: 'invariant', name: 'Payment.paymentMatchesOrder' }, holds: true, enforcement: 'rejection' },
        ],
        // the cardinality of d2's customer is decided (the slot holds a reference); whether it names an instance is not
        absentChecks: [{ about: key('Payment', 'b3'), source: { kind: 'invariant', name: 'Payment.bankTransferMinimum' } }, { about: key('Order', 'd2'), source: { kind: 'constraint' }, path: 'customer', holds: false }],
        undecided: [{ rule: 'Payment.bankTransferMinimum', instances: 1 }],
    },
});

add({
    id: '5.09-temporal-constraint-against-the-log',
    title: 'A due date checked at the instant the log says it was assigned; one with no log is not checked',
    rules: ['R5.4'],
    model: 'library',
    given: {
        add: [shelf(B('21', 'A field guide', '2026-02-15'), B('22', 'A map', '2026-01-01'))],
        patches: [{ op: 'set', target: ref('Book', '21'), path: 'dueBack', value: '2026-02-15', at: '2026-02-01T10:00:00Z' }],
        log: [{ step: 1, at: '2026-02-01T10:00:00Z', kind: 'edit', patch: 0, about: ref('Book', '21'), changes: [{ target: ref('Book', '21'), path: 'dueBack', from: null, to: '2026-02-15' }] }],
    },
    when: [{ checks: {} }],
    then: { checks: [{ about: key('Book', '21'), path: 'dueBack', source: { kind: 'constraint' }, holds: true }], absentChecks: [{ about: key('Book', '22'), path: 'dueBack', source: { kind: 'constraint' } }] },
});

add({
    id: '5.10-duplicate-detection',
    title: 'A member with the same name joining the same day is accepted, with a failing check',
    rules: ['R5.9'],
    model: 'library',
    given: { add: [M('31', 'Member One', 'card-31', '2026-03-02')] },
    when: [{ invoke: { command: 'JoinLibrary', operation: 'Join the library', arguments: { commandId: id('e52'), name: 'Member One', email: 'card-32' } } }],
    then: { steps: [{ step: 1, outcome: 'accepted', created: ['Member:?M'] }], checks: [{ about: 'Member:?M', source: { kind: 'constraint', name: 'duplicate detection' }, holds: false, enforcement: null }] },
});

add({
    id: '5.11-names-in-a-rule',
    title: 'A rule names a referenced class by its type name, and a child collection by its derived name',
    rules: ['R5.10', 'R9.2'],
    codes: ['OPS-W13'],
    model: 'library',
    given: { add: [M('31', null, 'card-31'), shelf(B('21', 'A field guide'), B('22', 'A map')), loan('11', 'active')] },
    when: [{ checks: {} }],
    then: {
        checks: [
            { about: key('Loan', '11'), source: { kind: 'invariant', name: 'Loan.memberNamed' }, holds: false, enforcement: 'rejection' },
            { about: key('Shelf', '41'), source: { kind: 'invariant', name: 'Shelf.notTooFull' }, holds: true, enforcement: 'alert' },
            { about: key('Loan', '11'), source: { kind: 'invariant', name: 'Loan.feeKnown' }, holds: true, enforcement: 'alert' },
        ],
    },
});

// ---- §6 Events and reactions ----------------------------------------------------

add({
    id: '6.01-payload-completion',
    title: 'An emits clause with no payload: identity of the about instance, the command’s field, the instance’s slot, else null',
    rules: ['R6.2', 'R6.3', 'R6.5', 'R6.6'],
    codes: ['OPS-W02'],
    model: 'flow',
    given: {},
    when: [{ invoke: { command: 'StartJob', operation: 'Start a job', arguments: { commandId: id('e61'), label: 'nightly' } } }],
    then: {
        steps: [{ step: 1, outcome: 'accepted', about: 'Job:?J', events: [{ name: 'JobStarted', payload: { jobId: '?J', label: 'nightly', owner: null, startedBy: null } }] }],
        agenda: [{ kind: 'command', command: 'AssignJob', arguments: { jobId: '?J', commandId: '?C' }, causedBy: { step: 1, event: 'JobStarted' } }],
    },
});

add({
    id: '6.02-a-reaction-that-cannot-fill-a-field',
    title: 'The reaction’s command lacks a required field the event does not carry: malformed when it runs',
    rules: ['R6.6', 'R6.7', 'R2.4'],
    codes: ['OPS-N10'],
    model: 'flow',
    given: {},
    when: [{ invoke: { command: 'StartJob', operation: 'Start a job', arguments: { commandId: id('e61'), label: 'nightly' } } }, { next: {} }],
    then: { steps: [{ step: 1, outcome: 'accepted' }, { step: 2, outcome: 'rejected', command: { name: 'AssignJob' }, causedBy: { step: 1, event: 'JobStarted' }, rejection: { kind: 'malformed', field: 'assignee', constraint: 'required' } }] },
});

add({
    id: '6.03-unknown-guard-does-not-fire',
    title: 'A guard on a note that is null is unknown: no command; on a vip client it fires',
    rules: ['R6.5'],
    model: 'accounts',
    given: { add: [K('81', 'Owner One', 100), K('83', 'Owner Three', 10, 'open', 'vip client')], run: accountsRun },
    when: [
        { invoke: { command: 'Deposit', operation: 'Deposit', arguments: { commandId: id('e62'), accountId: id('81'), amount: { value: 5, currency: 'EUR' } } } },
        { expect: { agenda: [] } },
        { invoke: { command: 'Deposit', operation: 'Deposit', arguments: { commandId: id('e63'), accountId: id('83'), amount: { value: 5, currency: 'EUR' } } } },
    ],
    then: { agenda: [{ kind: 'command', command: 'ThankClient', arguments: { accountId: id('83'), commandId: '?C' }, due: T0, causedBy: { step: 2, event: 'Deposited' } }] },
});

add({
    id: '6.04-injected-external-event-and-the-order-of-the-agenda',
    title: 'The payment provider’s PaymentFailed: its two reactions in declaration order, each a later step',
    rules: ['R6.4', 'R6.5', 'R6.6', 'R6.8', 'R8.3', 'R7.6'],
    operations: ['Cancel an order on payment failure', 'Handle payment failure', 'restock', 'increase', 'notifyCustomer'],
    codes: ['OPS-W09'],
    model: 'orders',
    given: ordersGiven(O1('draft'), Y1('pending')),
    when: [
        { inject: { event: 'PaymentFailed', payload: { paymentId: id('b1'), orderId: id('d1'), reason: 'Card declined', failedAt: T0 } } },
        { expect: { agenda: [{ kind: 'command', command: 'CancelAfterPaymentFailure', arguments: { orderId: id('d1') }, causedBy: { step: 1, event: 'PaymentFailed' } }, { kind: 'command', command: 'HandlePaymentFailure', arguments: { paymentId: id('b1') }, causedBy: { step: 1, event: 'PaymentFailed' } }] } },
        { runUntilQuiet: {} },
    ],
    then: {
        steps: [
            { step: 1, kind: 'event', about: key('Payment', 'b1'), events: [{ name: 'PaymentFailed', payload: { paymentId: id('b1'), orderId: id('d1'), reason: 'Card declined' } }] },
            { step: 2, outcome: 'accepted', operation: 'Cancel an order on payment failure', transitions: [tr('OrderLifecycle', 'draft', 'cancelled')], changes: [{ target: P1, path: 'stockQuantity', from: 10, to: 12 }], calls: [notify('c1', 'Your payment has failed and the order has been cancelled')], events: [{ name: 'OrderCancelled', payload: { orderId: id('d1'), reason: 'Order cancelled due to payment failure', cancelledAt: T0 } }] },
            { step: 3, outcome: 'accepted', operation: 'Handle payment failure', transitions: [tr('PaymentLifecycle', 'pending', 'failed')], calls: [notify('c1', 'Your payment has failed')], events: [{ name: 'PaymentFailureHandled', payload: { paymentId: id('b1') } }] },
        ],
        agenda: [],
    },
});

add({
    id: '6.05-step-budget',
    title: 'A reaction that retries its own job forever: the run stops at the step budget',
    rules: ['R6.9'],
    codes: ['OPS-R01', 'OPS-W06'],
    model: 'flow',
    given: { add: [{ $entity: 'Job', $id: id('62'), label: 'loop', attempts: 0, owner: null }], run: { options: { stepBudget: 3 } } },
    when: [{ invoke: { command: 'RetryJob', operation: 'Retry a job', arguments: { commandId: id('e64'), jobId: id('62') } } }, { runUntilQuiet: {} }],
    then: { steps: [{ step: 1, outcome: 'accepted' }, { step: 2, outcome: 'accepted' }, { step: 3, outcome: 'accepted' }, { step: 4, outcome: 'accepted' }], messages: [{ code: 'OPS-R01' }], state: [{ instance: key('Job', '62'), slots: { attempts: 4 } }], agenda: [{ kind: 'command', command: 'RetryJob' }] },
});

add({
    id: '6.06-events-declared-on-transitions-after-D14',
    title: 'After D14: the event of the transition taken follows the operation’s own',
    rules: ['R6.1'],
    applies: { after: 'D14' },
    model: 'transition-emits',
    given: { add: [{ $entity: 'Paper', $id: id('a5'), title: 'On queues', score: 7, status: 'submitted' }] },
    when: [{ invoke: { command: 'DecidePaper', operation: 'Decide on a paper', arguments: { paperId: id('a5') } } }],
    then: { steps: [{ step: 1, outcome: 'accepted', transitions: [tr('PaperLifecycle', 'submitted', 'accepted')], events: [{ name: 'PaperDecided' }, { name: 'PaperAccepted' }] }] },
});

add({
    id: '6.07-a-mapped-field-after-D4',
    title: 'After D4: the reaction maps the field the event does not carry, and its command runs',
    rules: ['R6.6'],
    applies: { after: 'D4' },
    model: 'flow-mapped',
    given: {},
    when: [{ invoke: { command: 'StartJob', operation: 'Start a job', arguments: { commandId: id('e61'), label: 'nightly' } } }, { report: {} }, { next: {} }],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', about: 'Job:?J' },
            { step: 2, outcome: 'accepted', command: { name: 'AssignJob', arguments: { jobId: '?J', assignee: 'night shift' } }, causedBy: { step: 1, event: 'JobStarted' }, changes: [{ target: 'Job:?J', path: 'owner', from: null, to: 'night shift' }] },
        ],
        report: [{ element: 'reaction AssignOnStart', class: 'executable', codes: [] }],
    },
});

add({
    id: '6.08-two-reactions-at-one-instant',
    title: 'Two reactions to one event are due at the same instant and run in declaration order',
    rules: ['R6.8', 'R6.5'],
    model: 'dispatch',
    given: { add: [{ $entity: 'Parcel', $id: id('a6'), label: 'parcel', status: 'created', senderNotified: false, receiverNotified: false }] },
    when: [
        { invoke: { command: 'ShipParcel', operation: 'Ship a parcel', arguments: { parcelId: id('a6') } } },
        { expect: { agenda: [{ kind: 'command', command: 'NotifySender', due: T0, causedBy: { step: 1, event: 'ParcelShipped' } }, { kind: 'command', command: 'NotifyReceiver', due: T0, causedBy: { step: 1, event: 'ParcelShipped' } }] } },
        { runUntilQuiet: {} },
    ],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', transitions: [tr('ParcelLifecycle', 'created', 'shipped')] },
            { step: 2, at: T0, outcome: 'accepted', operation: 'Notify the sender', causedBy: { step: 1, event: 'ParcelShipped' } },
            { step: 3, at: T0, outcome: 'accepted', operation: 'Notify the receiver', causedBy: { step: 1, event: 'ParcelShipped' } },
        ],
        state: [{ instance: key('Parcel', 'a6'), slots: { status: 'shipped', senderNotified: true, receiverNotified: true } }],
    },
});

add({
    id: '6.09-items-a-generator-left-undone',
    title: 'Opened at its as-of, a generated history whose generator skipped a reaction has nothing due; the skipped item is listed apart with its warning, and runs at the clock only by the reader’s choice',
    rules: ['R1.6', 'R7.6', 'R6.8'],
    model: 'dispatch',
    given: {
        add: [
            { $entity: 'Parcel', $id: id('a6'), label: 'parcel', status: 'shipped', senderNotified: true, receiverNotified: false },
            { $entity: 'Parcel', $id: id('a5'), label: 'second parcel', status: 'created', senderNotified: false, receiverNotified: false },
        ],
        warnings: [{ code: 'SYN-W011', severity: 'warning', message: 'NotifyReceiverOnShipped: the generator does not carry the reaction out', declarations: ['NotifyReceiverOnShipped'] }],
        log: [
            { step: 1, at: at('08:50'), kind: 'command', outcome: 'accepted', about: ref('Parcel', 'a6'), operation: 'Ship a parcel', command: { name: 'ShipParcel', arguments: { parcelId: id('a6') } }, transition: { machine: 'ParcelLifecycle', from: 'created', to: 'shipped' }, changes: [{ target: ref('Parcel', 'a6'), path: 'status', from: 'created', to: 'shipped' }], events: [{ id: id('ee1'), name: 'ParcelShipped', payload: { parcelId: id('a6') } }] },
            { step: 2, at: at('08:50'), kind: 'command', outcome: 'accepted', about: ref('Parcel', 'a6'), operation: 'Notify the sender', command: { name: 'NotifySender', arguments: { parcelId: id('a6') } }, causedBy: { step: 1, event: id('ee1') }, changes: [{ target: ref('Parcel', 'a6'), path: 'senderNotified', from: false, to: true }], events: [{ id: id('ee2'), name: 'SenderNotified', payload: { parcelId: id('a6') } }] },
        ],
    },
    when: [
        { expect: { agenda: [], leftUndone: [{ kind: 'command', command: 'NotifyReceiver', arguments: { parcelId: id('a6') }, due: at('08:50'), causedBy: { step: 1 }, warning: 'SYN-W011' }] } },
        { next: {} },
        { expect: { steps: [] } },
        { runLeftUndone: { index: 0 } },
        { invoke: { command: 'ShipParcel', operation: 'Ship a parcel', arguments: { parcelId: id('a5') } } },
    ],
    then: {
        steps: [
            { step: 3, at: T0, outcome: 'accepted', origin: 'agenda', operation: 'Notify the receiver', causedBy: { step: 1, event: 'ParcelShipped' }, changes: [{ target: key('Parcel', 'a6'), path: 'receiverNotified', from: false, to: true }] },
            { step: 4, at: T0, outcome: 'accepted', origin: 'invocation', operation: 'Ship a parcel' },
        ],
        leftUndone: [],
        agenda: [{ kind: 'command', command: 'NotifySender', arguments: { parcelId: id('a5') }, causedBy: { step: 4 } }, { kind: 'command', command: 'NotifyReceiver', arguments: { parcelId: id('a5') }, causedBy: { step: 4 } }],
    },
});

// ---- §7 Time (orders+, accounts) -------------------------------------------------

const S = (entity, tag) => key(entity, tag, entity === 'Product' || entity === 'Customer' || entity === 'ShopperNotice' ? undefined : 'Ordering');
const SO = tag => key('Order', tag, 'Ordering');
const SP = key('Product', 'a1', 'Ordering');
const SFP = key('Product', 'a1', 'Storefront');
const refreshStep = (step, changes, causedBy) => ({ step, kind: 'refresh', projection: { entity: 'Product', context: 'Storefront', by: 'ProductFeed', source: { entity: 'Product', context: 'Ordering' } }, changes, events: [], ...(causedBy ? { causedBy } : {}) });

add({
    id: '7.01-relative-deadline',
    title: 'Thirty minutes after OrderPlaced the unpaid order is cancelled by its reaction',
    rules: ['R7.1', 'R7.2', 'R7.5', 'R7.6', 'R6.8', 'R8.6'],
    model: 'shop',
    given: shopGiven(),
    when: [placeOrder(), { expect: { agenda: [{ kind: 'deadline', event: 'PaymentWindowElapsed', about: 'Ordering.Order:?O', due: at('09:30'), causedBy: { step: 1, event: 'OrderPlaced' } }] } }, { runUntil: at('10:00') }],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', about: 'Ordering.Order:?O' },
            { step: 2, kind: 'event', at: at('09:30'), about: 'Ordering.Order:?O', events: [{ name: 'PaymentWindowElapsed', payload: { orderId: '?O' } }], causedBy: { step: 1, event: 'OrderPlaced' } },
            { step: 3, at: at('09:30'), outcome: 'accepted', command: { name: 'CancelOrder', arguments: { orderId: '?O' } }, causedBy: { step: 2, event: 'PaymentWindowElapsed' }, transitions: [tr('OrderLifecycle', 'draft', 'cancelled')] },
            refreshStep(4, [{ target: SFP, path: 'stockQuantity', from: 10, to: 12 }], { step: 3 }),
        ],
        clock: at('10:00'),
        agenda: [],
    },
});

add({
    id: '7.02-a-guard-suppresses-the-deadline',
    title: 'An order cancelled before its deadline: the deadline falls due, its guard is false, nothing is recorded',
    rules: ['R7.5'],
    model: 'shop',
    given: shopGiven(),
    when: [placeOrder(), { expect: { steps: [{ step: 1, outcome: 'accepted', about: 'Ordering.Order:?O' }] } }, { runUntil: at('09:10') }, { invoke: { command: 'CancelOrder', operation: 'Cancel an order', arguments: { orderId: '?O' } } }, { runUntil: at('10:00') }],
    then: { steps: [{ step: 1, outcome: 'accepted' }, { step: 2, at: at('09:10'), outcome: 'accepted' }, refreshStep(3, [{ target: SFP, path: 'stockQuantity', from: 10, to: 12 }], { step: 2 })], agenda: [] },
});

add({
    id: '7.03-next-moves-the-clock',
    title: 'Next executes the first item of the agenda and moves the clock to its due instant',
    rules: ['R7.6'],
    model: 'shop',
    given: shopGiven(),
    when: [placeOrder(), { runUntil: at('09:05') }, { next: {} }],
    then: { steps: [{ step: 1 }, { step: 2, kind: 'event', at: at('09:30') }], clock: at('09:30'), agenda: [{ kind: 'command', command: 'CancelOrder', due: at('09:30') }] },
});

add({
    id: '7.04-absolute-deadline-armed-by-an-edit',
    title: 'Setting the date the customer asked for arms the absolute deadline; it falls due at midnight',
    rules: ['R7.3', 'R12.2'],
    model: 'shop',
    given: shopGiven(order('d1', 'shipped', [line('f1', 'a1', 2, 100, true)], { shop: true })),
    when: [{ edit: { op: 'set', target: SO('d1'), path: 'requiredDeliveryBy', value: '2026-03-05' } }, { runUntil: '2026-03-06T00:00:00Z' }],
    then: { steps: [{ step: 1, kind: 'edit' }, { step: 2, kind: 'event', at: '2026-03-05T00:00:00Z', about: SO('d1'), events: [{ name: 'DeliveryDateReached', payload: { orderId: id('d1') } }], causedBy: { step: 1 } }] },
});

add({
    id: '7.05-a-null-instant-removes-the-deadline',
    title: 'Clearing the date removes the deadline',
    rules: ['R7.3'],
    model: 'shop',
    given: shopGiven(order('d1', 'shipped', [line('f1', 'a1', 2, 100, true)], { shop: true })),
    when: [{ edit: { op: 'set', target: SO('d1'), path: 'requiredDeliveryBy', value: '2026-03-05' } }, { edit: { op: 'set', target: SO('d1'), path: 'requiredDeliveryBy', value: null } }, { runUntil: '2026-03-06T00:00:00Z' }],
    then: { steps: [{ step: 1, kind: 'edit' }, { step: 2, kind: 'edit' }], agenda: [] },
});

add({
    id: '7.06-recurring-event',
    title: 'Every morning at six, up to the horizon',
    rules: ['R7.4', 'R7.6', 'R6.2'],
    model: 'shop',
    given: { fixture: 'shop-base', run: { options: { horizon: '2026-03-04T12:00:00Z' } } },
    when: [{ runUntilNothingDue: {} }],
    then: {
        steps: [
            { step: 1, kind: 'event', at: '2026-03-03T06:00:00Z', events: [{ name: 'DailyReview', payload: { reviewedAt: '2026-03-03T06:00:00Z' } }] },
            { step: 2, kind: 'event', at: '2026-03-04T06:00:00Z', events: [{ name: 'DailyReview', payload: { reviewedAt: '2026-03-04T06:00:00Z' } }] },
        ],
        clock: '2026-03-04T12:00:00Z',
        agenda: [],
    },
});

add({
    id: '7.07-no-horizon',
    title: 'Run until nothing is due with a recurring event and no horizon is refused',
    rules: ['R7.6'],
    codes: ['OPS-R03'],
    model: 'shop',
    given: { fixture: 'shop-base' },
    when: [{ runUntilNothingDue: {} }],
    then: { steps: [], error: { code: 'OPS-R03' } },
});

add({
    id: '7.08-recurring-event-about-instances',
    title: 'A recurring event about accounts is raised for each open account, in creation order',
    rules: ['R7.4', 'R7.5'],
    model: 'accounts',
    given: { add: [K('81', 'Owner One', 100), K('82', 'Owner Two', 40, 'frozen'), K('83', 'Owner Three', 10)], run: { options: { horizon: '2026-12-31T00:00:00Z' } } },
    when: [{ runUntil: '2026-04-01T00:00:01Z' }],
    then: {
        steps: [
            { step: 1, kind: 'event', at: '2026-04-01T00:00:00Z', about: KK('81'), events: [{ name: 'MonthlyFee', payload: { accountId: id('81') } }] },
            { step: 2, kind: 'event', at: '2026-04-01T00:00:00Z', about: KK('83'), events: [{ name: 'MonthlyFee', payload: { accountId: id('83') } }] },
        ],
    },
});

add({
    id: '7.09-re-arming-replaces',
    title: 'A second reminder for the same account replaces the first deadline',
    rules: ['R7.2'],
    model: 'accounts',
    given: { add: [K('81', 'Owner One', 100)], run: accountsRun },
    when: [{ invoke: { command: 'RemindAccount', operation: 'Remind', arguments: { accountId: id('81') } } }, { runUntil: at('10:00') }, { invoke: { command: 'RemindAccount', operation: 'Remind', arguments: { accountId: id('81') } } }, { runUntil: '2026-03-03T12:00:00Z' }],
    then: { steps: [{ step: 1 }, { step: 2, at: at('10:00') }, { step: 3, kind: 'event', at: '2026-03-03T10:00:00Z', events: [{ name: 'ReminderDue' }], causedBy: { step: 2, event: 'Reminded' } }], agenda: [] },
});

add({
    id: '7.10-deadlines-on-the-calendar',
    title: 'An invoice issued on a Friday is due the next Monday, a business day later; still overdue a month later, it is written off',
    rules: ['R7.2', 'R3.4', 'R7.5'],
    model: 'billing',
    given: { clock: '2026-03-06T09:00:00Z' },
    when: [
        { invoke: { command: 'IssueInvoice', operation: 'Issue an invoice', arguments: { amount: 120 } } },
        { expect: { agenda: [{ kind: 'deadline', event: 'PaymentDue', due: '2026-03-09T09:00:00Z' }, { kind: 'deadline', event: 'WriteOffDue', due: '2026-04-06T09:00:00Z' }] } },
        { runUntil: '2026-04-07T00:00:00Z' },
    ],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', about: 'Invoice:?I' },
            { step: 2, kind: 'event', at: '2026-03-09T09:00:00Z', events: [{ name: 'PaymentDue' }], causedBy: { step: 1, event: 'InvoiceIssued' } },
            { step: 3, at: '2026-03-09T09:00:00Z', outcome: 'accepted', operation: 'Mark an invoice overdue', transitions: [tr('InvoiceLifecycle', 'issued', 'overdue')] },
            { step: 4, kind: 'event', at: '2026-04-06T09:00:00Z', events: [{ name: 'WriteOffDue' }], causedBy: { step: 1, event: 'InvoiceIssued' } },
            { step: 5, at: '2026-04-06T09:00:00Z', outcome: 'accepted', operation: 'Write an invoice off', transitions: [tr('InvoiceLifecycle', 'overdue', 'writtenOff')] },
        ],
        clock: '2026-04-07T00:00:00Z',
        agenda: [],
    },
});

add({
    id: '7.11-a-month-past-the-end-of-a-month',
    title: 'Issued on Saturday 31 January, an invoice is due on Monday 2 February and written off on 28 February',
    rules: ['R7.2', 'R3.4'],
    model: 'billing',
    given: { clock: '2026-01-31T09:00:00Z' },
    when: [{ invoke: { command: 'IssueInvoice', operation: 'Issue an invoice', arguments: { amount: 80 } } }],
    then: {
        steps: [{ step: 1, outcome: 'accepted' }],
        agenda: [{ kind: 'deadline', event: 'PaymentDue', due: '2026-02-02T09:00:00Z' }, { kind: 'deadline', event: 'WriteOffDue', due: '2026-02-28T09:00:00Z' }],
    },
});

add({
    id: '7.12-items-due-after-the-as-of',
    title: 'Deadlines a generated step armed that fall due after the recipe’s as-of are due as any other',
    rules: ['R1.6', 'R7.2'],
    model: 'billing',
    given: {
        clock: '2026-03-06T09:00:00Z',
        add: [{ $entity: 'Invoice', $id: id('b8'), amount: 120, status: 'issued', issuedAt: '2026-03-06T08:00:00Z' }],
        log: [
            { step: 1, at: '2026-03-06T08:00:00Z', kind: 'command', outcome: 'accepted', about: ref('Invoice', 'b8'), operation: 'Issue an invoice', command: { name: 'IssueInvoice', arguments: { commandId: id('e81'), amount: 120 } }, transition: { machine: 'InvoiceLifecycle', from: '[*]', to: 'issued' }, created: [ref('Invoice', 'b8')], changes: [{ target: ref('Invoice', 'b8'), path: 'amount', to: 120 }, { target: ref('Invoice', 'b8'), path: 'issuedAt', to: '2026-03-06T08:00:00Z' }, { target: ref('Invoice', 'b8'), path: 'status', to: 'issued' }], events: [{ id: id('ee3'), name: 'InvoiceIssued', payload: { invoiceId: id('b8') } }] },
        ],
    },
    when: [],
    then: {
        steps: [],
        leftUndone: [],
        agenda: [{ kind: 'deadline', event: 'PaymentDue', due: '2026-03-09T08:00:00Z', causedBy: { step: 1 } }, { kind: 'deadline', event: 'WriteOffDue', due: '2026-04-06T08:00:00Z', causedBy: { step: 1 } }],
    },
});

// ---- §8 Across contexts (orders+) -----------------------------------------------

add({
    id: '8.01-refresh-on-change',
    title: 'Restocking a product in Ordering: the Storefront copy shows what it had until its refresh step',
    rules: ['R8.1', 'R8.6', 'R8.7', 'R6.8'],
    model: 'shop',
    given: shopGiven(order('d1', 'confirmed', [line('f1', 'a1', 2, 100, true)], { shop: true })),
    when: [
        { invoke: { command: 'CancelOrder', operation: 'Cancel an order', arguments: { orderId: id('d1') } } },
        { expect: { state: [{ instance: SFP, slots: { stockQuantity: 10 } }, { instance: SP, slots: { stockQuantity: 12 } }], agenda: [{ kind: 'refresh', projection: { entity: 'Product', context: 'Storefront' }, due: T0, causedBy: { step: 1 } }] } },
        { next: {} },
    ],
    then: { steps: [{ step: 1, outcome: 'accepted' }, refreshStep(2, [{ target: SFP, path: 'stockQuantity', from: 10, to: 12 }], { step: 1 })], state: [{ instance: SFP, slots: { stockQuantity: 12 } }], agenda: [] },
});

add({
    id: '8.02-a-refresh-that-changes-nothing',
    title: 'Editing a source field the copy does not hold: the refresh changes nothing and is not appended',
    rules: ['R8.6', 'R8.4'],
    model: 'shop',
    given: shopGiven(),
    when: [{ edit: { op: 'set', target: SP, path: 'description', value: 'A lamp for the desk' } }, { next: {} }],
    then: { steps: [{ step: 1, kind: 'edit' }], agenda: [] },
});

add({
    id: '8.03-synchronous-view',
    title: 'The Storefront’s customer is a view of Ordering’s: it reads the edit at once',
    rules: ['R8.5', 'R8.1'],
    model: 'shop',
    given: shopGiven(),
    when: [{ edit: { op: 'set', target: key('Customer', 'c1', 'Ordering'), path: 'name', value: 'Customer Uno' } }],
    then: { steps: [{ step: 1, kind: 'edit' }], state: [{ instance: key('Customer', 'c1', 'Storefront'), view: true, slots: { name: 'Customer Uno' } }], agenda: [] },
});

add({
    id: '8.04-delivery-between-contexts',
    title: 'Ordering’s OrderConfirmed reaches the Storefront as an external event, after Ordering’s own reaction',
    rules: ['R8.2', 'R6.4', 'R6.8', 'R8.1'],
    model: 'shop',
    given: shopGiven(order('d1', 'draft', [line('f1', 'a1', 2, 100, true)], { shop: true }), payment('b1', 'd1', 'captured', { shop: true })),
    when: [
        { invoke: { command: 'ConfirmOrder', operation: 'Confirm an order after payment', arguments: { orderId: id('d1') } } },
        { expect: { agenda: [{ kind: 'command', command: 'NotifyOrderConfirmation', context: 'Ordering' }, { kind: 'delivery', event: 'OrderConfirmed', context: 'Storefront' }] } },
        { runUntilQuiet: {} },
    ],
    then: {
        steps: [
            { step: 1, outcome: 'accepted' },
            { step: 2, outcome: 'accepted', command: { name: 'NotifyOrderConfirmation' } },
            { step: 3, kind: 'event', events: [{ name: 'OrderConfirmed', payload: { orderId: id('d1'), confirmedAt: T0 } }], causedBy: { step: 1, event: 'OrderConfirmed' } },
            { step: 4, outcome: 'accepted', operation: 'Post a confirmation notice', causedBy: { step: 3, event: 'OrderConfirmed' }, created: ['Storefront.ShopperNotice:?N'], events: [{ name: 'NoticePosted', payload: { noticeId: '?N' } }] },
        ],
        state: [{ instance: 'Storefront.ShopperNotice:?N', slots: { orderId: id('d1'), text: 'Thank you, your order is confirmed', postedAt: T0 } }],
        agenda: [],
    },
});

add({
    id: '8.05-injection-and-guards',
    title: 'The carrier’s ParcelDelivered: its reaction’s guard is false for a confirmed order, true for a shipped one',
    rules: ['R8.3', 'R6.5', 'R6.7'],
    model: 'shop',
    given: shopGiven(order('d1', 'confirmed', [line('f1', 'a1', 2, 100, true)], { shop: true }), order('d2', 'shipped', [line('f2', 'a1', 1, 100, true)], { shop: true })),
    when: [
        { inject: { event: 'ParcelDelivered', context: 'Ordering', payload: { orderId: id('d1'), deliveredAt: T0 } } },
        { expect: { agenda: [] } },
        { inject: { event: 'ParcelDelivered', context: 'Ordering', payload: { orderId: id('d2'), deliveredAt: T0 } } },
        { runUntilQuiet: {} },
    ],
    then: {
        steps: [
            { step: 1, kind: 'event', about: SO('d1') },
            { step: 2, kind: 'event', about: SO('d2') },
            { step: 3, outcome: 'accepted', command: { name: 'DeliverOrder', arguments: { orderId: id('d2') } }, causedBy: { step: 2, event: 'ParcelDelivered' }, transitions: [tr('OrderLifecycle', 'shipped', 'delivered')] },
            { step: 4, outcome: 'accepted', command: { name: 'NotifyOrderDelivery' }, causedBy: { step: 3, event: 'OrderDelivered' } },
        ],
        agenda: [],
    },
});

add({
    id: '8.06-causal-depth',
    title: 'With a causal depth of 1, the chain stops before the notification',
    rules: ['R6.9'],
    codes: ['OPS-R02'],
    model: 'shop',
    given: { ...shopGiven(order('d2', 'shipped', [line('f2', 'a1', 1, 100, true)], { shop: true })), run: { options: { disabledRecurringEvents: ['DailyReview'], causalDepth: 1 } } },
    when: [{ inject: { event: 'ParcelDelivered', context: 'Ordering', payload: { orderId: id('d2'), deliveredAt: T0 } } }, { runUntilQuiet: {} }],
    then: { steps: [{ step: 1, kind: 'event' }, { step: 2, command: { name: 'DeliverOrder' } }], messages: [{ code: 'OPS-R02' }], agenda: [{ kind: 'command', command: 'NotifyOrderDelivery' }] },
});

add({
    id: '8.07-an-edited-copy-is-overwritten',
    title: 'A hand edit of a copy lasts until the next refresh',
    rules: ['R8.6', 'R12.3'],
    model: 'shop',
    given: shopGiven(),
    when: [{ edit: { op: 'set', target: SFP, path: 'stockQuantity', value: 99 } }, { edit: { op: 'set', target: SP, path: 'stockQuantity', value: 11 } }, { next: {} }],
    then: { steps: [{ step: 1, kind: 'edit' }, { step: 2, kind: 'edit' }, refreshStep(3, [{ target: SFP, path: 'stockQuantity', from: 99, to: 11 }], { step: 2 })], state: [{ instance: SFP, slots: { stockQuantity: 11 } }] },
});

add({
    id: '8.08-compensation',
    title: 'Restocking above the shelf’s capacity: the step stands, the refresh then the compensating command follow',
    rules: ['R5.6', 'R6.8', 'R8.6'],
    model: 'shop',
    given: shopGiven(order('d4', 'confirmed', [line('f4', 'a1', 495, 100, true)], { shop: true })),
    when: [
        { invoke: { command: 'CancelOrder', operation: 'Cancel an order', arguments: { orderId: id('d4') } } },
        { expect: { agenda: [{ kind: 'refresh', projection: { entity: 'Product', context: 'Storefront' } }, { kind: 'command', command: 'ReturnSurplusStock', arguments: { productId: id('a1') }, causedBy: { step: 1 } }] } },
        { runUntilQuiet: {} },
    ],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', changes: [{ target: SP, path: 'stockQuantity', from: 10, to: 505 }] },
            refreshStep(2, [{ target: SFP, path: 'stockQuantity', from: 10, to: 505 }], { step: 1 }),
            { step: 3, outcome: 'accepted', operation: 'Return surplus stock', changes: [{ target: SP, path: 'stockQuantity', from: 505, to: 500 }], events: [{ name: 'SurplusReturned' }] },
            refreshStep(4, [{ target: SFP, path: 'stockQuantity', from: 505, to: 500 }], { step: 3 }),
        ],
        agenda: [],
    },
});

add({
    id: '8.09-a-field-map-after-D10',
    title: 'After D10: the copy takes its heading from the source’s title, as the map says',
    rules: ['R8.4', 'R8.6'],
    applies: { after: 'D10' },
    model: 'market',
    given: {
        add: [
            { $entity: 'Item', $context: 'Catalog', $id: id('b9'), title: 'Desk lamp', price: 100 },
            { $entity: 'Listing', $context: 'Shopfront', $id: id('b9'), heading: 'Desk lamp', price: 100 },
        ],
    },
    when: [{ invoke: { command: 'RenameItem', operation: 'Rename an item', arguments: { itemId: id('b9'), title: 'Reading lamp' } } }, { runUntilQuiet: {} }, { report: {} }],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', changes: [{ target: key('Item', 'b9'), path: 'title', from: 'Desk lamp', to: 'Reading lamp' }] },
            { step: 2, kind: 'refresh', projection: { entity: 'Listing', source: { entity: 'Item', context: 'Catalog' } }, causedBy: { step: 1 }, changes: [{ target: key('Listing', 'b9'), path: 'heading', from: 'Desk lamp', to: 'Reading lamp' }] },
        ],
        state: [{ instance: key('Listing', 'b9'), slots: { heading: 'Reading lamp', price: 100 } }],
        report: [{ element: 'projection Listing', class: 'executable', codes: [] }],
    },
});

add({
    id: '8.10-a-read-only-copy-lists-nothing',
    title: 'The storefront’s copy of a product lists nothing; the source product lists the compensation that designates it',
    rules: ['R2.17', 'R8.7', 'R2.5'],
    model: 'shop',
    given: shopGiven(),
    when: [
        { list: { on: SFP, expect: [] } },
        { list: { on: SP, expect: [{ operation: 'Return surplus stock', owner: 'ShelfService', command: 'ReturnSurplusStock', on: 'instance', from: null, arguments: { productId: id('a1') }, missing: [], outcome: 'accepted', issuedBy: [{ compensation: 'StockWithinShelf' }] }] } },
    ],
    then: { steps: [] },
});

add({
    id: '8.11-a-synchronous-view-read-in-a-step',
    title: 'A precondition reads a product through a synchronous view, by a path through the shelf’s reference and by resolves: decided, never unknown, refused while the source is a draft and accepted once it is active',
    rules: ['R8.5', 'R2.7', 'R2.8', 'R8.1'],
    model: 'shelving',
    given: {
        add: [
            { $entity: 'Product', $context: 'Catalogue', $id: id('a1'), name: 'Lamp', status: 'draft' },
            { $entity: 'Shelf', $context: 'Shop', $id: id('5a'), label: 'A1', shown: false, featured: false, product: ref('ProductView', 'a1', 'Shop') },
        ],
    },
    when: [
        { invoke: { command: 'ShowShelf', operation: 'Show a shelf', arguments: { shelfId: id('5a') } } },
        { invoke: { command: 'FeatureProduct', operation: 'Feature a product on a shelf', arguments: { shelfId: id('5a'), productId: id('a1') } } },
        { expect: { state: [{ instance: key('ProductView', 'a1', 'Shop'), view: true, slots: { status: 'draft' } }] } },
        { invoke: { command: 'ActivateProduct', operation: 'Activate a product', arguments: { productId: id('a1') } } },
        { expect: { state: [{ instance: key('ProductView', 'a1', 'Shop'), view: true, slots: { status: 'active' } }] } },
        { invoke: { command: 'ShowShelf', operation: 'Show a shelf', arguments: { shelfId: id('5a') } } },
        { invoke: { command: 'FeatureProduct', operation: 'Feature a product on a shelf', arguments: { shelfId: id('5a'), productId: id('a1') } } },
    ],
    then: {
        steps: [
            { step: 1, outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'productActive', reason: 'Only an active product is shown', unknown: false, notHeld: null, unresolved: null } },
            { step: 2, outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'featuredActive', reason: 'Only an active product is featured', unknown: false, notHeld: null, unresolved: null } },
            { step: 3, outcome: 'accepted', changes: [{ target: key('Product', 'a1', 'Catalogue'), path: 'status', from: 'draft', to: 'active' }] },
            { step: 4, outcome: 'accepted', changes: [{ target: key('Shelf', '5a', 'Shop'), path: 'shown', from: false, to: true }] },
            { step: 5, outcome: 'accepted', changes: [{ target: key('Shelf', '5a', 'Shop'), path: 'featured', from: false, to: true }] },
        ],
    },
});

// ---- §9 Agreements ---------------------------------------------------------------

add({
    id: '9.01-agreement-as-a-check',
    title: 'Every confirmed order has a captured payment: a check after each step, never an effect; its compensation is offered',
    rules: ['R9.1', 'R9.2', 'R9.3'],
    model: 'shop',
    given: shopGiven(order('d1', 'draft', [line('f1', 'a1', 2, 100, true)], { shop: true }), payment('b1', 'd1', 'captured', { shop: true })),
    when: [
        { invoke: { command: 'ConfirmOrder', operation: 'Confirm an order after payment', arguments: { orderId: id('d1') } } },
        { expect: { checks: [{ about: SO('d1'), source: { kind: 'agreement', name: 'ConfirmedOrdersArePaid' }, holds: true, enforcement: null }] } },
        { edit: { op: 'set', target: key('Payment', 'b1', 'Ordering'), path: 'status', value: 'refunded' } },
    ],
    then: {
        checks: [{ about: SO('d1'), source: { kind: 'agreement', name: 'ConfirmedOrdersArePaid' }, holds: false, enforcement: null }],
        offers: [{ agreement: 'ConfirmedOrdersArePaid', operations: ['Process payment for an order'] }],
        agenda: [{ kind: 'command', command: 'NotifyOrderConfirmation' }, { kind: 'delivery', event: 'OrderConfirmed' }],
    },
});

add({
    id: '9.02-compensation-as-a-card-action',
    title: 'A broken agreement offers its compensation on the order the failing check is about, the order filled, the method missing',
    rules: ['R2.19', 'R9.3'],
    model: 'shop',
    given: shopGiven(order('d1', 'draft', [line('f1', 'a1', 2, 100, true)], { shop: true }), payment('b1', 'd1', 'captured', { shop: true })),
    when: [
        { invoke: { command: 'ConfirmOrder', operation: 'Confirm an order after payment', arguments: { orderId: id('d1') } } },
        { edit: { op: 'set', target: key('Payment', 'b1', 'Ordering'), path: 'status', value: 'refunded' } },
    ],
    then: {
        offers: [{ agreement: 'ConfirmedOrdersArePaid', operations: ['Process payment for an order'], actions: [{ operation: 'Process payment for an order', command: 'ProcessPayment', about: null, arguments: { orderId: id('d1') }, missing: ['method'] }] }],
    },
});

// ---- §10 The executability report --------------------------------------------------

add({
    id: '10.01-the-orders-report',
    title: 'The report of the orders model after M1 to M3 (§10.8)',
    rules: [],
    codes: ['OPS-S01', 'OPS-S02', 'OPS-W01', 'OPS-W04', 'OPS-W09'],
    model: 'orders',
    given: {},
    when: [{ report: {} }],
    then: {
        report: [
            { element: op('Order', 'Place a new order'), class: 'executable', codes: [] },
            { element: op('Order', 'Confirm an order after payment'), class: 'executable', codes: ['OPS-W04'] },
            { element: op('Order', 'Cancel an order'), class: 'executable', codes: [] },
            { element: op('Order', 'Ship a confirmed order'), class: 'executable', codes: ['OPS-W04'] },
            { element: op('Order', 'Deliver a shipped order'), class: 'executable', codes: [] },
            { element: op('Order', 'Cancel an order on payment failure'), class: 'with a stub', codes: ['OPS-S01'] },
            { element: op('Order', 'Notify customer when order is confirmed'), class: 'with a stub', codes: ['OPS-S01', 'OPS-S02', 'OPS-W01'] },
            { element: op('Order', 'Notify customer of delivery'), class: 'with a stub', codes: ['OPS-S01', 'OPS-W01'] },
            { element: op('Payment', 'Process payment for an order'), class: 'executable', codes: [] },
            { element: op('Payment', 'Capture a payment'), class: 'executable', codes: [] },
            { element: op('Payment', 'Refund a captured payment'), class: 'executable', codes: [] },
            { element: op('Payment', 'Handle payment failure'), class: 'with a stub', codes: ['OPS-S01'] },
            { element: op('Payment', 'Notify customer of refund'), class: 'with a stub', codes: ['OPS-S01', 'OPS-W01'] },
            { element: 'Product.increase', class: 'executable', codes: [] },
            { element: 'PricingCalculator.computeTotal', class: 'executable', codes: [] },
            { element: 'StockService.restock', class: 'executable', codes: [] },
            { element: 'NotificationService.notifyCustomer', class: 'with a stub', codes: ['OPS-S01'] },
            ...['NotifyCustomerOnOrderConfirmed', 'NotifyCustomerOnOrderDelivered', 'CancelOrderOnPaymentFailed', 'HandleFailureOnPaymentFailed', 'NotifyCustomerOnPaymentRefunded'].map(r => ({ element: `reaction ${r}`, class: 'executable', codes: [] })),
            { element: 'event PaymentFailed', codes: ['OPS-W09'] },
            { element: 'invariant Order.productMustBeAvailable', codes: [] },
        ],
        reportComplete: ['operations', 'reactions'],
    },
});

add({
    id: '10.02-what-cannot-run',
    title: 'One operation per reason it cannot run, and the defects and stubs around them',
    rules: ['R2.3', 'R2.6', 'R2.7', 'R3.5', 'R3.6', 'R3.9', 'R8.4', 'R8.7', 'R2.14', 'R2.8'],
    codes: ['OPS-N01', 'OPS-N02', 'OPS-N03', 'OPS-N04', 'OPS-N05', 'OPS-N06', 'OPS-N07', 'OPS-N08', 'OPS-N09', 'OPS-S01', 'OPS-S03', 'OPS-S04', 'OPS-W03', 'OPS-W07', 'OPS-W08', 'OPS-D03', 'OPS-D04', 'OPS-D08', 'OPS-D09'],
    model: 'lab',
    given: {},
    when: [{ report: {} }],
    then: {
        report: [
            { element: op('Widget', 'Make a widget'), class: 'with a stub', codes: ['OPS-S03'] },
            { element: op('Widget', 'Clone a widget'), class: 'executable', codes: ['OPS-D09'] },
            { element: op('Widget', 'Count widgets'), class: 'not executable', codes: ['OPS-N03', 'OPS-W01'] },
            { element: op('Widget', 'Weigh a widget'), class: 'not executable', codes: ['OPS-N04'] },
            { element: op('Widget', 'Link a widget'), class: 'not executable', codes: ['OPS-N05', 'OPS-W01'] },
            { element: op('Widget', 'Paint a widget'), class: 'not executable', codes: ['OPS-N08', 'OPS-W01'] },
            { element: op('Widget', 'Copy a catalog item'), class: 'not executable', codes: ['OPS-N07', 'OPS-W03'] },
            { element: op('Widget', 'Probe a widget'), class: 'not executable', codes: ['OPS-N09', 'OPS-S01'] },
            { element: op('Widget', 'Twice on a widget'), class: 'not executable', codes: ['OPS-N02', 'OPS-W01'] },
            { element: op('Gizmo', 'Twice on a gizmo'), class: 'not executable', codes: ['OPS-N02', 'OPS-W03', 'OPS-W01'] },
            { element: 'Widget.peek', class: 'executable', codes: ['OPS-D04'] },
            { element: op('Gizmo', 'Make a gizmo'), class: 'executable', codes: ['OPS-D03'] },
            { element: op('Gizmo', 'Rename a gizmo'), class: 'executable', codes: ['OPS-W03'] },
            { element: op('Box', 'Fill a box'), class: 'not executable', codes: ['OPS-N06'] },
            { element: op('Code', 'Issue a code'), class: 'with a stub', codes: ['OPS-S04'] },
            { element: 'Sensor.read', class: 'with a stub', codes: ['OPS-S01'] },
            { element: 'reaction OnWidgetMade', class: 'not executable', codes: ['OPS-N01'] },
            { element: 'error event WidgetNotMade', codes: ['OPS-D08'], until: 'D3' },
            { element: 'projection Supplier', class: 'executable', codes: ['OPS-W07'] },
            { element: 'projection Core.Device', class: 'executable', codes: ['OPS-W08'] },
            { element: 'Painter.paintIt', class: 'executable', codes: ['OPS-W01'] },
        ],
    },
});

add({
    id: '10.03-machine-defects',
    title: 'The defects a machine can carry',
    rules: ['R4.1', 'R4.2', 'R4.3', 'R4.4', 'R4.6'],
    codes: ['OPS-D01', 'OPS-D02', 'OPS-D05', 'OPS-D06', 'OPS-D07'],
    model: 'workflow',
    given: {},
    when: [{ report: {} }],
    then: {
        report: [
            { element: op('Doc', 'Create a doc'), class: 'executable', codes: ['OPS-D01'] },
            { element: op('Doc', 'Weigh'), class: 'executable', codes: ['OPS-D07'] },
            { element: op('Doc', 'Touch'), class: 'executable', codes: ['OPS-D02'] },
            { element: op('Note', 'Write a note'), class: 'executable', codes: ['OPS-D05'] },
            { element: op('Note', 'Draft a note'), class: 'executable', codes: [] },
            { element: 'machine Doc.DocLifecycle', codes: ['OPS-D06'] },
        ],
    },
});

add({
    id: '10.04-a-transition-that-names-a-command',
    title: 'A transition may name a command: the operation it triggers takes it; when the command has several handlers or none, OPS-W11, and the transition is never taken',
    rules: ['R4.1', 'R2.3', 'R4.8'],
    codes: ['OPS-W11', 'OPS-N02', 'OPS-N01'],
    model: 'workflow-on-command',
    given: { add: [D('51', 'approved'), D('52', 'rejected')] },
    when: [{ report: {} }, { invoke: { command: 'RetireDoc', arguments: { docId: id('52') } } }, docCmd('PublishDoc', 'Publish', '51')],
    then: {
        error: { code: 'OPS-N01' },
        state: [{ instance: DK('52'), slots: { status: 'rejected' } }],
        report: [
            { element: 'machine Doc.DocVisibility', codes: [] },
            { element: 'machine Doc.DocLifecycle', codes: ['OPS-D06', 'OPS-W11'] },
            { element: op('Doc', 'Archive'), class: 'not executable', codes: ['OPS-N02', 'OPS-W01'] },
            { element: op('Note', 'Archive a note'), class: 'not executable', codes: ['OPS-N02', 'OPS-W03', 'OPS-W01'] },
        ],
        steps: [{ step: 1, outcome: 'accepted', transitions: [tr('DocLifecycle', 'approved', 'archived'), tr('DocVisibility', 'hidden', 'shown')] }],
    },
});

add({
    id: '10.05-advisories-of-events-and-reactions',
    title: 'A required payload field nobody fills, a reaction that cannot fill its command, a cycle of reactions',
    rules: ['R6.2', 'R6.6', 'R6.9'],
    codes: ['OPS-W02', 'OPS-N10', 'OPS-W06'],
    model: 'flow',
    given: {},
    when: [{ report: {} }],
    then: {
        report: [
            { element: op('Job', 'Start a job'), class: 'executable', codes: ['OPS-W02'] },
            { element: 'reaction AssignOnStart', class: 'not executable', codes: ['OPS-N10'] },
            { element: 'reaction RetryForever', class: 'executable', codes: ['OPS-W06'] },
        ],
    },
});

add({
    id: '10.06-advisories-of-rules',
    title: 'A rule that reads a member of a text, a derived collection name, a comparison with null',
    rules: ['R5.7', 'R5.10', 'R3.4'],
    codes: ['OPS-W05', 'OPS-W13', 'OPS-W14'],
    model: 'library',
    given: {},
    when: [{ report: {} }],
    then: {
        report: [
            { element: 'invariant Slug.short', codes: ['OPS-W05'] },
            { element: 'invariant Shelf.notTooFull', codes: ['OPS-W13'] },
            { element: 'invariant Loan.feeKnown', codes: ['OPS-W14'] },
            { element: 'invariant Loan.memberNamed', codes: [] },
        ],
    },
});

const SCORING_STUB = `import type { Scoring_isCreditworthy } from '../credit.stub-types.ts';

const isCreditworthy: Scoring_isCreditworthy = args => args.applicant === 'Applicant A';
export default isCreditworthy;
`;
const BAD_STUB = `import type { Scoring_isCreditworthy } from '../credit.stub-types.ts';

const isCreditworthy: Scoring_isCreditworthy = () => Date.now() > 0;
export default isCreditworthy;
`;
const app1 = (tag, applicant) => ({ $entity: 'Application', $id: id(tag), applicant, status: 'submitted' });
const approve = tag => ({ invoke: { command: 'ApproveApplication', operation: 'Approve an application', arguments: { applicationId: id(tag) } } });

add({
    id: '10.07-a-default-stub-that-decides',
    title: 'The default stub of a boolean SPI operation would decide a precondition: reported',
    rules: ['R11.6'],
    codes: ['OPS-S01', 'OPS-W10'],
    model: 'credit',
    given: {},
    when: [{ report: {} }],
    then: { report: [{ element: op('Application', 'Approve an application'), class: 'with a stub', codes: ['OPS-S01', 'OPS-W10'] }, { element: 'Scoring.isCreditworthy', class: 'with a stub', codes: ['OPS-S01'] }] },
});

add({
    id: '10.08-a-written-stub',
    title: 'With a written stub, the precondition is decided by it; the generation records it',
    rules: ['R11.3', 'R11.6', 'R11.7'],
    codes: ['OPS-S01', 'OPS-S05'],
    model: 'credit',
    given: { add: [app1('a7', 'Applicant A'), app1('a8', 'Applicant B')], stubs: { 'Scoring.isCreditworthy': { file: 'credit.stubs/Scoring.isCreditworthy.ts', author: 'agent', source: SCORING_STUB } } },
    when: [{ report: {} }, approve('a7'), approve('a8')],
    then: {
        report: [
            { element: op('Application', 'Approve an application'), class: 'with a stub', codes: ['OPS-S01', 'OPS-S05'] },
            { element: 'Scoring.isCreditworthy', class: 'with a stub', codes: ['OPS-S01', 'OPS-S05'] },
        ],
        steps: [
            { step: 1, outcome: 'accepted', transitions: [tr('ApplicationLifecycle', 'submitted', 'approved')], calls: [{ target: 'Scoring.isCreditworthy', arguments: { applicant: 'Applicant A' }, result: true, stub: 'Scoring.isCreditworthy' }] },
            { step: 2, outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'creditworthy', reason: 'The applicant is not creditworthy' }, calls: [{ target: 'Scoring.isCreditworthy', arguments: { applicant: 'Applicant B' }, result: false }] },
        ],
        stubs: [{ operation: 'Scoring.isCreditworthy', file: 'credit.stubs/Scoring.isCreditworthy.ts', author: 'agent' }],
    },
});

add({
    id: '10.09-one-name-in-two-contexts',
    title: 'Two contexts each declare a Board: the report reads each operation in its own context and names it with its context, and each runs on its own Board',
    rules: ['R8.1', 'R3.1', 'R2.5'],
    model: 'boards',
    given: {
        add: [
            { $entity: 'Board', $context: 'Planning', $id: id('b1'), title: 'Roadmap', columns: 3, status: 'open' },
            { $entity: 'Board', $context: 'Governance', $id: id('b2'), name: 'Trustees', seats: 5, term: 'sitting' },
        ],
    },
    when: [
        { report: {} },
        { invoke: { command: 'AddColumn', operation: 'Add a column', arguments: { boardId: id('b1') } } },
        { invoke: { command: 'AddSeat', operation: 'Add a seat', arguments: { boardId: id('b2') } } },
    ],
    then: {
        report: [
            { element: 'Planning.Board."Add a column"', class: 'executable', codes: [] },
            { element: 'Governance.Board."Add a seat"', class: 'executable', codes: [] },
        ],
        steps: [
            { step: 1, outcome: 'accepted', changes: [{ target: key('Board', 'b1', 'Planning'), path: 'columns', from: 3, to: 4 }] },
            { step: 2, outcome: 'accepted', changes: [{ target: key('Board', 'b2', 'Governance'), path: 'seats', from: 5, to: 6 }] },
        ],
    },
});

add({
    id: '10.10-rules-and-machines-in-two-contexts',
    title: 'Each context’s Board has its own invariant and machine: the report lists both, each named with its context, and each machine moves its own Board',
    rules: ['R8.1', 'R4.1', 'R5.2'],
    model: 'boards',
    given: {
        add: [
            { $entity: 'Board', $context: 'Planning', $id: id('b1'), title: 'Roadmap', columns: 3, status: 'open' },
            { $entity: 'Board', $context: 'Governance', $id: id('b2'), name: 'Trustees', seats: 2, term: 'sitting' },
        ],
    },
    when: [
        { report: {} },
        { checks: {} },
        { invoke: { command: 'ArchiveBoard', operation: 'Archive a board', arguments: { boardId: id('b1') } } },
        { invoke: { command: 'DissolveBoard', operation: 'Dissolve a board', arguments: { boardId: id('b2') } } },
    ],
    then: {
        report: [
            { element: 'invariant Planning.Board.columnsAtLeastOne', codes: [] },
            { element: 'invariant Governance.Board.seatsAtLeastThree', codes: [] },
            { element: 'machine Planning.Board.BoardLifecycle', codes: [] },
            { element: 'machine Governance.Board.BoardTerm', codes: [] },
        ],
        steps: [
            { step: 1, outcome: 'accepted', transitions: [tr('BoardLifecycle', 'open', 'archived')] },
            { step: 2, outcome: 'accepted', transitions: [tr('BoardTerm', 'sitting', 'dissolved')] },
        ],
        checks: [
            { about: key('Board', 'b1', 'Planning'), source: { kind: 'invariant', name: 'columnsAtLeastOne' }, holds: true, enforcement: 'rejection' },
            { about: key('Board', 'b2', 'Governance'), source: { kind: 'invariant', name: 'seatsAtLeastThree' }, holds: false, enforcement: 'alert' },
        ],
        absentChecks: [{ about: key('Board', 'b1', 'Planning'), source: { kind: 'invariant', name: 'seatsAtLeastThree' } }, { about: key('Board', 'b2', 'Governance'), source: { kind: 'invariant', name: 'columnsAtLeastOne' } }],
    },
});

add({
    id: '10.11-an-agreement-across-contexts',
    title: 'An agreement Planning declares over its Board and Governance’s Director is read in Planning, whichever participant it is checked on: one value, no rule left undecided',
    rules: ['R9.2', 'R5.2', 'R8.1'],
    model: 'boards',
    given: {
        add: [
            { $entity: 'Board', $context: 'Planning', $id: id('b1'), title: 'Roadmap', columns: 3, status: 'open' },
            { $entity: 'Board', $context: 'Governance', $id: id('b2'), name: 'Trustees', seats: 5, term: 'sitting' },
            { $entity: 'Director', $context: 'Governance', $id: id('d1'), name: 'Director One' },
            { $entity: 'Director', $context: 'Governance', $id: id('d2'), name: 'Director Two' },
        ],
    },
    when: [{ checks: {} }],
    then: {
        checks: [
            { about: key('Board', 'b1', 'Planning'), source: { kind: 'agreement', name: 'EnoughColumns' }, holds: true, enforcement: null },
            { about: key('Director', 'd1', 'Governance'), source: { kind: 'agreement', name: 'EnoughColumns' }, holds: true, enforcement: null },
            { about: key('Director', 'd2', 'Governance'), source: { kind: 'agreement', name: 'EnoughColumns' }, holds: true, enforcement: null },
        ],
        absentChecks: [{ about: key('Board', 'b2', 'Governance'), source: { kind: 'agreement', name: 'EnoughColumns' } }],
        notUndecided: ['EnoughColumns'],
    },
});

add({
    id: '10.12-a-value-type-in-two-contexts',
    title: 'Two contexts each declare a value type Budget with its own invariant: each board’s budget is checked by its own context’s, which the other context’s would break',
    rules: ['R5.2', 'R8.1'],
    model: 'boards',
    given: {
        add: [
            { $entity: 'Board', $context: 'Planning', $id: id('b1'), title: 'Roadmap', columns: 3, status: 'open', budget: { amount: 2000 } },
            { $entity: 'Board', $context: 'Governance', $id: id('b2'), name: 'Trustees', seats: 5, term: 'sitting', budget: { amount: -5 } },
        ],
    },
    when: [{ checks: {} }],
    then: {
        checks: [
            { about: key('Board', 'b1', 'Planning'), source: { kind: 'invariant', name: 'nonNegative' }, holds: true, enforcement: 'rejection' },
            { about: key('Board', 'b2', 'Governance'), source: { kind: 'invariant', name: 'capped' }, holds: true, enforcement: 'rejection' },
        ],
        absentChecks: [
            { about: key('Board', 'b1', 'Planning'), source: { kind: 'invariant', name: 'capped' } },
            { about: key('Board', 'b2', 'Governance'), source: { kind: 'invariant', name: 'nonNegative' } },
        ],
        notUndecided: ['nonNegative', 'capped'],
    },
});

add({
    id: '10.13-a-value-type-held-in-another-context',
    title: 'A value type Planning declares, held by Governance’s boards, has its invariant read in Planning: its enum member resolves there, though Governance declares a Fund of its own',
    rules: ['R5.2', 'R8.1', 'R5.10'],
    model: 'boards',
    given: {
        add: [
            { $entity: 'Board', $context: 'Governance', $id: id('b2'), name: 'Trustees', seats: 5, term: 'sitting', budget: null, grant: { amount: 50, fund: 'seed' } },
            { $entity: 'Board', $context: 'Governance', $id: id('b3'), name: 'Wardens', seats: 5, term: 'sitting', budget: null, grant: { amount: 500, fund: 'seed' } },
        ],
    },
    when: [{ checks: {} }],
    then: {
        checks: [
            { about: key('Board', 'b2', 'Governance'), source: { kind: 'invariant', name: 'seedCapped' }, holds: true, enforcement: 'rejection' },
            { about: key('Board', 'b3', 'Governance'), source: { kind: 'invariant', name: 'seedCapped' }, holds: false, enforcement: 'rejection' },
        ],
        notUndecided: ['seedCapped'],
    },
});

// ---- §11 Stubs at run time ---------------------------------------------------------------

const NOTIFY_STUB = `import type { NotificationService_notifyCustomer } from '../orders.stub-types.ts';

const notifyCustomer: NotificationService_notifyCustomer = (args, ctx) => {
  const customer = ctx.state.get('Customer', args.customerId);
  if (customer === null || customer.status === 'closed') {
    ctx.fail('The customer cannot be reached');
  }
};
export default notifyCustomer;
`;

add({
    id: '11.01-a-stub-that-fails-on-purpose',
    title: 'The written notification stub fails for a closed customer: the whole step is refused',
    rules: ['R11.4', 'R11.7', 'R2.9', 'R2.10'],
    model: 'orders',
    given: { ...ordersGiven(order('d5', 'draft', [line('f5', 'a1', 2, 100)], { customer: 'c3' }), payment('b5', 'd5', 'pending')), stubs: { 'NotificationService.notifyCustomer': { file: 'orders.stubs/NotificationService.notifyCustomer.ts', author: 'agent', source: NOTIFY_STUB } } },
    when: [{ invoke: { command: 'HandlePaymentFailure', operation: 'Handle payment failure', arguments: { paymentId: id('b5') } } }],
    then: {
        steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'service-failure', reason: 'The customer cannot be reached' }, calls: [{ target: 'NotificationService.notifyCustomer', arguments: { customerId: id('c3'), message: 'Your payment has failed' }, stub: 'NotificationService.notifyCustomer' }], events: [] }],
        state: [{ instance: key('Payment', 'b5'), slots: { status: 'pending' } }],
    },
});

add({
    id: '11.02-a-stub-that-breaks-its-contract',
    title: 'A stub that reads Date.now is a stub-error',
    rules: ['R11.5', 'R2.9'],
    model: 'credit',
    given: { add: [app1('a7', 'Applicant A')], stubs: { 'Scoring.isCreditworthy': { file: 'credit.stubs/Scoring.isCreditworthy.ts', author: 'human', source: BAD_STUB } } },
    when: [approve('a7')],
    then: { steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'stub-error' } }], state: [{ instance: key('Application', 'a7'), slots: { status: 'submitted' } }] },
});

add({
    id: '12.08-a-fork-from-an-inexact-step',
    title: 'Forked at step 1 of an inexact log, a counter keeps its final value for a slot a later unlogged step changed, and the fork names that slot as not known; a slot step 1 logged is known',
    rules: ['R12.7', 'R12.4'],
    model: 'counters',
    given: {
        add: [C1({ label: 'first', value: 7, a: 0, b: 0 })],
        log: [
            { step: 1, at: at('08:00'), kind: 'command', outcome: 'accepted', exact: false, about: ref('Counter', 1), operation: 'Create a counter', command: { name: 'CreateCounter', arguments: { commandId: id('e91'), label: 'first' } }, created: [ref('Counter', 1)], changes: [{ target: ref('Counter', 1), path: 'label', to: 'first' }], events: [{ id: id('ee5'), name: 'CounterCreated', payload: { number: 1 } }] },
            { step: 2, at: at('08:30'), kind: 'command', outcome: 'accepted', exact: false, about: ref('Counter', 1), operation: 'Increment', command: { name: 'Increment', arguments: { commandId: id('e92'), counterNumber: 1 } }, changes: [], events: [{ id: id('ee6'), name: 'Incremented', payload: { number: 1 } }] },
        ],
    },
    when: [{ cursor: 1 }, { edit: { op: 'set', target: CK, path: 'label', value: 'renamed' } }],
    then: {
        fork: { parent: { step: 1 }, steps: [{ step: 1, operation: 'Create a counter' }, { step: 2, kind: 'edit' }], notKnown: { includes: [{ target: CK, path: 'value' }], excludes: [{ target: CK, path: 'label' }] } },
        state: [{ instance: CK, slots: { label: 'renamed', value: 7 } }],
    },
});

// ---- §13.3: generated histories the interpreter replays (the generator's alignments) ----

const scenario = (name, domain, seed, horizon, asOf, populations, outcomes, options) => ({ $schema: 'https://specy.ai/schemas/synth-scenario/1.json', name, domain, seed, horizon, asOf, populations, outcomes, ...(options ? { options } : {}) });
add({
    id: '12.04-a-generated-history-over-two-machines',
    title: 'A history the generator plans over an entity with two machines replays with no difference: writing enters both, publishing takes a transition in each',
    rules: ['R12.8', 'R4.8', 'R2.16'],
    model: 'publishing',
    given: {},
    when: [
        { generate: { scenario: scenario('PublishingSpring', 'publishing.domain', 14, { from: '2026-03-01', to: '2026-06-01' }, '2026-06-01T00:00:00Z', [{ entity: 'Article', count: 50 }], [{ kind: 'mix', machine: 'Article.ArticleLifecycle', values: { draft: 0.2, review: 0.3, published: 0.5 } }]), seed: 14 } },
        { replay: {} },
        { checkProbes: {} },
    ],
    then: {
        steps: [],
        messages: [],
        logIncludes: [
            { operation: 'Write an article', outcome: 'accepted', transitions: [tr('ArticleLifecycle', '[*]', 'draft'), tr('ArticleVisibility', '[*]', 'hidden')] },
            { operation: 'Publish an article', outcome: 'accepted', transitions: [tr('ArticleLifecycle', 'review', 'published'), tr('ArticleVisibility', 'hidden', 'shown')] },
        ],
    },
});

add({
    id: '12.05-a-generated-history-with-ties',
    title: 'A generated history in which both reactions to a shipment fall at one instant replays with no difference, the sender’s notice always first',
    rules: ['R12.8', 'R6.8'],
    model: 'dispatch',
    given: {},
    when: [
        { generate: { scenario: scenario('DispatchWeek', 'dispatch.domain', 12, { from: '2026-03-01', to: '2026-03-15' }, '2026-03-15T00:00:00Z', [{ entity: 'Parcel', count: 40 }], [{ kind: 'mix', machine: 'Parcel.ParcelLifecycle', values: { created: 0.25, shipped: 0.75 } }], { reactionLatency: '1s' }), seed: 12 } },
        { replay: {} },
    ],
    then: {
        steps: [],
        messages: [],
        logOrder: [{ before: { operation: 'Notify the sender' }, after: { operation: 'Notify the receiver' }, sameCause: true, sameInstant: true }],
    },
});

add({
    id: '12.06-a-generated-history-with-calendar-deadlines',
    title: 'A generated history whose deadlines fall a business day and a calendar month after their invoice replays with no difference',
    rules: ['R12.8', 'R7.2', 'R3.4'],
    model: 'billing',
    given: {},
    when: [
        { generate: { scenario: scenario('BillingQ1', 'billing.domain', 13, { from: '2026-01-01', to: '2026-04-01' }, '2026-04-01T00:00:00Z', [{ entity: 'Invoice', count: 80 }], [{ kind: 'mix', machine: 'Invoice.InvoiceLifecycle', values: { issued: 0.1, paid: 0.6, overdue: 0.15, writtenOff: 0.15 } }]), seed: 13 } },
        { replay: {} },
    ],
    then: {
        steps: [],
        messages: [],
        logIncludes: [{ kind: 'event', events: [{ name: 'PaymentDue' }] }, { kind: 'event', events: [{ name: 'WriteOffDue' }] }],
    },
});

add({
    id: '12.07-a-generated-history-reading-the-latest',
    title: 'A generated history of claims assessed several times replays with no difference; the generator probes the settlement where the latest assessment is not approved, and the interpreter refuses every probe',
    rules: ['R12.8', 'R2.16', 'R2.7'],
    model: 'claims',
    given: {},
    when: [
        { generate: { scenario: scenario('ClaimsQ1', 'claims.domain', 11, { from: '2026-01-01', to: '2026-04-01' }, '2026-04-01T00:00:00Z', [{ entity: 'Claim', count: 60 }, { entity: 'Assessment', per: 'Claim', min: 1, max: 3 }], [{ kind: 'mix', machine: 'Claim.ClaimLifecycle', values: { open: 0.4, settled: 0.6 } }], { rejections: 8 }), seed: 11 } },
        { replay: {} },
        { checkProbes: {} },
    ],
    then: { steps: [], messages: [], logIncludes: [{ operation: 'Settle a claim', outcome: 'accepted' }, { operation: 'Settle a claim', outcome: 'rejected', probe: true, rejection: { kind: 'precondition', precondition: 'approved' } }] },
});

add({
    id: '12.09-a-generated-history-with-a-machine-of-its-own',
    title: 'A generated history walks the visibility machine’s own operations, hiding and showing articles alone, and features shown ones; it replays with no difference',
    rules: ['R12.8', 'R4.8', 'R2.16'],
    model: 'publishing-own',
    given: {},
    when: [
        { generate: { scenario: scenario('PublishingOwn', 'publishing-own.domain', 15, { from: '2026-03-01', to: '2026-06-01' }, '2026-06-01T00:00:00Z', [{ entity: 'Article', count: 40 }], [{ kind: 'mix', machine: 'Article.ArticleLifecycle', values: { draft: 0.1, review: 0.2, published: 0.4, featured: 0.3 } }]), seed: 15 } },
        { replay: {} },
        { checkProbes: {} },
    ],
    then: {
        steps: [],
        messages: [],
        logIncludes: [
            { operation: 'Hide an article', outcome: 'accepted', transitions: [tr('ArticleVisibility', 'shown', 'hidden')] },
            { operation: 'Show an article', outcome: 'accepted', transitions: [tr('ArticleVisibility', 'hidden', 'shown')] },
            { operation: 'Feature an article', outcome: 'accepted', transitions: [tr('ArticleLifecycle', 'published', 'featured'), tr('ArticleVisibility', 'shown', 'shown')] },
        ],
    },
});

// ---- §11 Stubs: defaults, failures, folders, determinism ----------------

const request = (tag, extra = {}) => ({ $entity: 'Request', $id: id(tag), applicant: 'Applicant A', score: 0, reference: null, doubled: 0, ...extra });
const RQ = key('Request', 'c7');
const vetStub = (body, extra = '') => `import type { Checks_vet } from '../vetting.stub-types.ts';
${extra}
const vet: Checks_vet = ${body};
export default vet;
`;
const listedVet = (source, author = 'agent') => ({ 'Checks.vet': { file: 'vetting.stubs/Checks.vet.ts', author, source } });
const vetOnce = { invoke: { command: 'VetRequest', operation: 'Vet a request', arguments: { requestId: id('c7') } } };
const refused = (...mentions) => ({ steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'stub-error', reasonMentions: ['Checks.vet', ...mentions] }, calls: [{ target: 'Checks.vet', arguments: { applicant: 'Applicant A' }, stub: 'Checks.vet' }], events: [] }] });

add({
    id: '11.03-default-stubs',
    title: 'With no written stub, each service operation gets the default its return type gives: an int and a uuid drawn, nothing for void, the registrant whose identity is the argument; each listed as a default stub',
    rules: ['R11.6', 'R11.7', 'R3.9'],
    codes: ['OPS-S01', 'OPS-W10'],
    model: 'vetting',
    given: { add: [request('c7'), { $entity: 'Registrant', $id: id('d9'), name: 'Registrant One' }] },
    when: [
        { report: {} },
        { invoke: { command: 'ScoreRequest', operation: 'Score a request', arguments: { requestId: id('c7') } } },
        { invoke: { command: 'FindRegistrant', operation: 'Find the registrant', arguments: { requestId: id('c7'), registrantId: id('d9') } } },
        { invoke: { command: 'FindRegistrant', operation: 'Find the registrant', arguments: { requestId: id('c7'), registrantId: id('db') } } },
    ],
    then: {
        report: [
            { element: op('Request', 'Score a request'), class: 'with a stub', codes: ['OPS-S01'] },
            { element: op('Request', 'Find the registrant'), class: 'with a stub', codes: ['OPS-S01', 'OPS-W01', 'OPS-W10'] },
            { element: op('Request', 'Vet a request'), class: 'with a stub', codes: ['OPS-S01', 'OPS-W01', 'OPS-W10'] },
            { element: op('Request', 'Double the score'), class: 'executable', codes: [] },
        ],
        steps: [
            {
                step: 1, outcome: 'accepted',
                calls: [
                    { target: 'Checks.score', arguments: { applicant: 'Applicant A' }, result: '?S', stub: 'Checks.score' },
                    { target: 'Checks.reference', arguments: { applicant: 'Applicant A' }, result: '?U', stub: 'Checks.reference' },
                    { target: 'Checks.log', arguments: { applicant: 'Applicant A' }, result: null, stub: 'Checks.log' },
                ],
                changes: [{ target: RQ, path: 'score', to: '?S' }, { target: RQ, path: 'reference', from: null, to: '?U' }],
            },
            { step: 2, outcome: 'accepted', calls: [{ target: 'Registry.find', arguments: { id: id('d9') }, result: ref('Registrant', 'd9'), stub: 'Registry.find' }] },
            { step: 3, outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'known', reason: 'No such registrant' }, calls: [{ target: 'Registry.find', arguments: { id: id('db') }, result: null, stub: 'Registry.find' }] },
        ],
        stubs: [{ operation: 'Checks.score', author: 'default', file: null }, { operation: 'Checks.reference', author: 'default' }, { operation: 'Checks.log', author: 'default' }, { operation: 'Registry.find', author: 'default' }],
    },
});

add({
    id: '11.04-what-a-default-lacks',
    title: 'Where no default is plausible, the report says what is missing for one: the type of a result used but not declared, the result and rule of a function the model does not declare',
    rules: ['R11.6'],
    codes: ['OPS-N04', 'OPS-N09'],
    model: 'lab',
    given: {},
    when: [{ report: {} }],
    then: {
        report: [
            { element: op('Widget', 'Weigh a widget'), class: 'not executable', codes: ['OPS-N04'], missing: ['OPS-N04'] },
            { element: op('Widget', 'Probe a widget'), class: 'not executable', codes: ['OPS-N09', 'OPS-S01'], missing: ['OPS-N09'] },
        ],
    },
});

const failure = (idSuffix, title, body, mentions, extra = '', run) => add({
    id: `11.${idSuffix}`,
    title,
    rules: ['R11.5', 'R2.9'],
    model: 'vetting',
    given: { add: [request('c7')], stubs: listedVet(vetStub(body, extra)), ...(run ? { run } : {}) },
    when: [vetOnce],
    then: refused(...mentions),
});
failure('05-a-stub-that-throws', 'A stub that throws is a stub-error, its message in the reason', "() => { throw new Error('vetting service unavailable'); }", ['failed', 'vetting service unavailable']);
failure('06-a-stub-over-its-budget', 'A stub that runs longer than the stub time budget is a stub-error', '() => { for (;;) { } }', ['longer than', '50ms'], '', { options: { stubTimeBudget: '50ms' } });
failure('07-a-stub-that-calls-math-random', 'A stub that calls Math.random is a stub-error: randomness comes from ctx.random only', '() => Math.random() < 2', ['Math.random']);
failure('08-a-stub-that-reaches-a-timer', 'A stub finds no timer: setTimeout is not there, and reaching for it is a stub-error', '() => { setTimeout(() => undefined, 0); return true; }', ['setTimeout']);
failure('09-a-stub-of-the-wrong-type', 'A stub that returns a text for a boolean is a stub-error', "() => 'yes'", ['returns', 'boolean']);
failure('10-a-stub-that-returns-a-promise', 'A stub that returns a promise is a stub-error: a stub is synchronous', 'async () => true', ['promise']);
add({
    id: '11.11-a-stub-that-imports',
    title: 'A stub that imports more than types cannot run',
    rules: ['R11.5', 'R2.9'],
    model: 'vetting',
    given: { add: [request('c7')], stubs: listedVet("import { readFileSync } from 'node:fs';\nconst vet = () => typeof readFileSync === 'function';\nexport default vet;\n") },
    when: [vetOnce],
    then: refused('cannot run', 'imports'),
});
add({
    id: '11.12-a-stub-without-a-default-function',
    title: 'A stub that exports no default function is a stub-error',
    rules: ['R11.5', 'R2.9'],
    model: 'vetting',
    given: { add: [request('c7')], stubs: listedVet('export const vet = () => true;\n') },
    when: [vetOnce],
    then: refused('default'),
});

failure('22-a-stub-with-an-enum', 'A stub that declares an enum is not erasable TypeScript, and cannot run', '() => Verdict.Clear === 0', ['cannot run', 'enum', 'not erasable'], 'enum Verdict { Clear, Refused }');
failure('23-a-stub-with-a-parameter-property', 'A stub whose class declares a parameter property is not erasable TypeScript, and cannot run', '() => new Gate(true).isOpen()', ['cannot run', 'parameter property', 'not erasable'], 'class Gate {\n    constructor(private open: boolean) {}\n    isOpen(): boolean { return this.open; }\n}');

add({
    id: '11.13-a-stub-keeps-nothing-between-calls',
    title: 'A stub that counts its calls in a module variable starts again at each call: both vettings are cleared',
    rules: ['R11.5', 'R11.10'],
    model: 'vetting',
    given: { add: [request('c7')], stubs: listedVet(vetStub('() => { calls += 1; return calls === 1; }', 'let calls = 0;')) },
    when: [vetOnce, vetOnce],
    then: { steps: [{ step: 1, outcome: 'accepted', calls: [{ target: 'Checks.vet', result: true, stub: 'Checks.vet' }] }, { step: 2, outcome: 'accepted', calls: [{ target: 'Checks.vet', result: true, stub: 'Checks.vet' }] }] },
});

add({
    id: '11.14-a-stub-drawing-from-ctx-random',
    title: 'A stub that draws from ctx.random gives the same log on every run of the same history and seed',
    rules: ['R11.10', 'R1.9', 'R11.3'],
    model: 'vetting',
    given: {
        add: [request('c7')],
        stubs: { 'Checks.score': { file: 'vetting.stubs/Checks.score.ts', author: 'agent', source: "import type { Checks_score } from '../vetting.stub-types.ts';\n\nconst score: Checks_score = (args, ctx) => ctx.random.int(1, 100);\nexport default score;\n" } },
    },
    when: [
        { invoke: { command: 'ScoreRequest', operation: 'Score a request', arguments: { requestId: id('c7') } } },
        { invoke: { command: 'ScoreRequest', operation: 'Score a request', arguments: { requestId: id('c7') } } },
    ],
    then: { steps: [{ step: 1, outcome: 'accepted', calls: [{ target: 'Checks.score', result: '?S1', stub: 'Checks.score' }, { target: 'Checks.reference', stub: 'Checks.reference' }, { target: 'Checks.log', stub: 'Checks.log' }] }, { step: 2, outcome: 'accepted' }], stubs: [{ operation: 'Checks.score', author: 'agent', file: 'vetting.stubs/Checks.score.ts' }] },
});

add({
    id: '11.15-stubs-in-the-folder',
    title: 'Unlisted stubs in the model’s folder are used and listed with the author their first line declares, a person’s unless it says an agent wrote it; one that names nothing, and one for an operation with a body, are reported and not used',
    rules: ['R11.9', 'R11.7'],
    codes: ['OPS-W15'],
    model: 'vetting',
    given: {
        add: [request('c7', { score: 4 })],
        files: {
            'vetting.stubs/Checks.vet.ts': vetStub('() => true'),
            'vetting.stubs/Checks.unknown.ts': 'const unknown = () => true;\nexport default unknown;\n',
            'vetting.stubs/Scoring.double.ts': 'const double = () => 99;\nexport default double;\n',
            'vetting.stubs/Checks.score.ts': "// written by an agent (specy:domain-stubs)\nimport type { Checks_score } from '../vetting.stub-types.ts';\n\nconst score: Checks_score = () => 7;\nexport default score;\n",
        },
    },
    when: [
        { report: {} },
        vetOnce,
        { invoke: { command: 'DoubleScore', operation: 'Double the score', arguments: { requestId: id('c7') } } },
        { invoke: { command: 'ScoreRequest', operation: 'Score a request', arguments: { requestId: id('c7') } } },
    ],
    then: {
        report: [
            { element: 'stub file vetting.stubs/Checks.unknown.ts', codes: ['OPS-W15'] },
            { element: 'stub file vetting.stubs/Scoring.double.ts', codes: ['OPS-W15'] },
        ],
        steps: [
            { step: 1, outcome: 'accepted', calls: [{ target: 'Checks.vet', result: true, stub: 'Checks.vet' }] },
            { step: 2, outcome: 'accepted', calls: [], changes: [{ target: RQ, path: 'doubled', from: 0, to: 8 }] },
            { step: 3, outcome: 'accepted', calls: [{ target: 'Checks.score', result: 7, stub: 'Checks.score' }, { target: 'Checks.reference' }, { target: 'Checks.log' }] },
        ],
        stubs: [{ operation: 'Checks.vet', file: 'vetting.stubs/Checks.vet.ts', author: 'human' }, { operation: 'Checks.score', file: 'vetting.stubs/Checks.score.ts', author: 'agent' }],
    },
});

add({
    id: '11.16-two-files-for-one-stub',
    title: 'When the generation lists one file for an operation and the folder holds another, the listed one is used and the other reported',
    rules: ['R11.9'],
    codes: ['OPS-W15'],
    model: 'vetting',
    given: {
        add: [request('c7')],
        stubs: { 'Checks.vet': { file: 'reviewed/vet.ts', author: 'human', source: vetStub('() => true') } },
        files: { 'vetting.stubs/Checks.vet.ts': vetStub('() => false') },
    },
    when: [{ report: {} }, vetOnce],
    then: {
        report: [{ element: 'stub file vetting.stubs/Checks.vet.ts', codes: ['OPS-W15'] }],
        steps: [{ step: 1, outcome: 'accepted', calls: [{ target: 'Checks.vet', result: true, stub: 'Checks.vet' }] }],
        stubs: [{ operation: 'Checks.vet', file: 'reviewed/vet.ts', author: 'human' }],
    },
});

add({
    id: '11.17-a-stub-reads-another-context',
    title: 'A venue’s permit gateway stub reads the permits of the registry context it stands in for: an active permit admits the member, a lapsed one does not',
    rules: ['R11.3'],
    model: 'network',
    given: {
        add: [
            { $entity: 'Permit', $context: 'Registry', $id: 'L-1', status: 'active' },
            { $entity: 'Permit', $context: 'Registry', $id: 'L-2', status: 'lapsed' },
            { $entity: 'Member', $context: 'Venue', $id: id('e1'), permitNumber: 'L-1', admitted: false },
            { $entity: 'Member', $context: 'Venue', $id: id('e2'), permitNumber: 'L-2', admitted: false },
        ],
        stubs: {
            'PermitGateway.check': {
                file: 'network.stubs/PermitGateway.check.ts',
                author: 'agent',
                source: "// written by an agent (specy:domain-stubs)\nimport type { PermitGateway_check } from '../network.stub-types.ts';\n\nconst check: PermitGateway_check = (args, ctx) => ctx.state.all('Permit').some(l => l.$id === args.number && l.status === 'active');\nexport default check;\n",
            },
        },
    },
    when: [
        { invoke: { command: 'AdmitMember', operation: 'Admit a member', arguments: { memberId: id('e1') } } },
        { invoke: { command: 'AdmitMember', operation: 'Admit a member', arguments: { memberId: id('e2') } } },
    ],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', calls: [{ target: 'PermitGateway.check', arguments: { number: 'L-1' }, result: true, stub: 'PermitGateway.check' }], changes: [{ target: key('Member', 'e1', 'Venue'), path: 'admitted', from: false, to: true }] },
            { step: 2, outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'permitted', reason: 'The member holds no active permit' }, calls: [{ target: 'PermitGateway.check', arguments: { number: 'L-2' }, result: false, stub: 'PermitGateway.check' }] },
        ],
    },
});

add({
    id: '11.18-a-function-stub',
    title: 'A function the model does not declare runs with a function stub, which receives the call’s arguments in order; the operation is with a stub, OPS-S05 beside its OPS-N04',
    rules: ['R11.1', 'R11.7', 'R11.9', 'R3.9'],
    codes: ['OPS-N04', 'OPS-S05'],
    model: 'vetting',
    given: { add: [request('c7')], stubs: { weight: { file: 'vetting.stubs/weight.ts', author: 'agent', source: "import type { Function_weight } from '../vetting.stub-types.ts';\n\nconst weight: Function_weight = args => String(args[0]).length;\nexport default weight;\n" } } },
    when: [{ report: {} }, { invoke: { command: 'WeighRequest', operation: 'Weigh a request', arguments: { requestId: id('c7') } } }],
    then: {
        report: [{ element: op('Request', 'Weigh a request'), class: 'with a stub', codes: ['OPS-N04', 'OPS-S05'] }],
        steps: [{ step: 1, outcome: 'accepted', calls: [{ target: 'weight', arguments: ['Applicant A'], result: 11, stub: 'weight' }], changes: [{ target: RQ, path: 'score', from: 0, to: 11 }] }],
        stubs: [{ operation: 'weight', file: 'vetting.stubs/weight.ts', author: 'agent' }],
    },
});

add({
    id: '11.19-an-operation-stub',
    title: 'An operation whose effects the model cannot state runs with an operation stub that returns them; the call records the command’s arguments; the operation is with a stub, OPS-S05 beside the OPS-N03 of its effect',
    rules: ['R11.1', 'R11.7', 'R11.9'],
    codes: ['OPS-N03', 'OPS-S05'],
    model: 'vetting',
    given: {
        add: [request('c7')],
        stubs: { 'Request.ReassignRequest': { file: 'vetting.stubs/Request.ReassignRequest.ts', author: 'agent', source: "import type { Request_ReassignRequest } from '../vetting.stub-types.ts';\n\nconst reassign: Request_ReassignRequest = input => ({ sets: [{ target: { $ref: 'Request', id: input.target.$id }, slots: { applicant: 'Applicant B' } }] });\nexport default reassign;\n" } },
    },
    when: [{ report: {} }, { invoke: { command: 'ReassignRequest', operation: 'Reassign a request', arguments: { requestId: id('c7') } } }],
    then: {
        report: [{ element: op('Request', 'Reassign a request'), class: 'with a stub', codes: ['OPS-N03', 'OPS-S05'] }],
        steps: [{ step: 1, outcome: 'accepted', calls: [{ target: 'Request.ReassignRequest', arguments: { requestId: id('c7') }, stub: 'Request.ReassignRequest' }], changes: [{ target: RQ, path: 'applicant', from: 'Applicant A', to: 'Applicant B' }] }],
    },
});

add({
    id: '11.20-repository-stubs',
    title: 'A repository operation the repository derives takes no stub, its file reported; one it does not derive takes a service stub, used by the precondition that reads it',
    rules: ['R11.9', 'R3.9'],
    codes: ['OPS-W15'],
    model: 'vetting',
    given: {
        add: [request('c7')],
        stubs: { 'RequestRepository.findOpen': { file: 'vetting.stubs/RequestRepository.findOpen.ts', author: 'agent', source: "import type { RequestRepository_findOpen } from '../vetting.stub-types.ts';\n\nconst findOpen: RequestRepository_findOpen = (args, ctx) => Array.from({ length: 12 }, () => ctx.state.all('Request')[0]);\nexport default findOpen;\n" } },
        files: { 'vetting.stubs/RequestRepository.findByApplicant.ts': 'const findByApplicant = () => [];\nexport default findByApplicant;\n' },
    },
    when: [{ report: {} }, { invoke: { command: 'CountOpenRequests', operation: 'Count open requests', arguments: { requestId: id('c7') } } }],
    then: {
        report: [{ element: 'stub file vetting.stubs/RequestRepository.findByApplicant.ts', codes: ['OPS-W15'] }],
        steps: [{ step: 1, outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'few', reason: 'Too many open requests' }, calls: [{ target: 'RequestRepository.findOpen', stub: 'RequestRepository.findOpen' }] }],
    },
});

add({
    id: '11.21-a-projection-stub-that-fails',
    title: 'A projection stub that throws rejects the refresh as a whole, the copy keeping what it had; a projection stub for a view synced by query is reported and not used',
    rules: ['R8.7', 'R11.5', 'R11.7', 'R11.9'],
    codes: ['OPS-W15'],
    model: 'shop',
    given: {
        ...shopGiven(order('d1', 'confirmed', [line('f1', 'a1', 2, 100, true)], { shop: true })),
        stubs: { 'Storefront.Product.projection': { file: 'shop.stubs/Storefront.Product.projection.ts', author: 'agent', source: "const project = () => { throw new Error('the feed is down'); };\nexport default project;\n" } },
        files: { 'shop.stubs/Storefront.Customer.projection.ts': 'const project = () => null;\nexport default project;\n' },
    },
    when: [{ report: {} }, { invoke: { command: 'CancelOrder', operation: 'Cancel an order', arguments: { orderId: id('d1') } } }, { next: {} }],
    then: {
        report: [{ element: 'stub file shop.stubs/Storefront.Customer.projection.ts', codes: ['OPS-W15'] }],
        steps: [
            { step: 1, outcome: 'accepted', changes: [{ target: SP, path: 'stockQuantity', from: 10, to: 12 }] },
            { step: 2, kind: 'refresh', outcome: 'rejected', rejection: { kind: 'stub-error', reasonMentions: ['Storefront.Product.projection', 'the feed is down'] }, changes: [], calls: [{ target: 'Storefront.Product.projection', stub: 'Storefront.Product.projection' }] },
        ],
        state: [{ instance: SFP, slots: { stockQuantity: 10 } }],
        agenda: [],
    },
});

const REQUEST = ref('Request', 'c7');
const byApplicant = { applicant: 'Applicant A' };
const agentVet = '// written by an agent (specy:domain-stubs)\n' + vetStub('() => true');
add({
    id: '11.24-two-versions-of-one-stub',
    title: 'A history the default stub answered, then a step a written stub of the same operation answers: both are listed, and the call names the written version by its digest',
    rules: ['R11.7', 'R11.9'],
    model: 'vetting',
    given: {
        add: [request('c7')],
        defaultStubs: ['Checks.vet'],
        log: [{ step: 1, at: at('08:00'), kind: 'command', outcome: 'accepted', about: REQUEST, operation: 'Vet a request', command: { name: 'VetRequest', arguments: { requestId: id('c7') } }, changes: [], calls: [{ target: 'Checks.vet', arguments: byApplicant, result: true, stub: 'Checks.vet' }], events: [{ id: id('ef4'), name: 'RequestVetted', payload: { requestId: id('c7') } }], defects: [], alerts: [] }],
        files: { 'vetting.stubs/Checks.vet.ts': agentVet },
    },
    when: [vetOnce],
    then: {
        steps: [{ step: 2, outcome: 'accepted', calls: [{ target: 'Checks.vet', result: true, stub: 'Checks.vet', stubSha256: '?H' }] }],
        stubs: [{ operation: 'Checks.vet', author: 'default', file: null, sha256: null }, { operation: 'Checks.vet', author: 'agent', file: 'vetting.stubs/Checks.vet.ts', sha256: '?H' }],
    },
});

add({
    id: '11.25-a-replay-keeps-the-default-that-answered',
    title: 'A step the default stub answered replays with its recorded result, though a written stub that would refuse is now in the folder; the next step is the written stub’s',
    rules: ['R11.7', 'R12.8'],
    model: 'vetting',
    given: {
        add: [request('c7')],
        defaultStubs: ['Checks.vet'],
        log: [{ step: 1, at: at('08:00'), kind: 'command', outcome: 'accepted', about: REQUEST, operation: 'Vet a request', command: { name: 'VetRequest', arguments: { requestId: id('c7') } }, changes: [], calls: [{ target: 'Checks.vet', arguments: byApplicant, result: true, stub: 'Checks.vet' }], events: [{ id: id('ef5'), name: 'RequestVetted', payload: { requestId: id('c7') } }], defects: [], alerts: [] }],
        files: { 'vetting.stubs/Checks.vet.ts': '// written by an agent (specy:domain-stubs)\n' + vetStub('() => false') },
    },
    when: [{ replay: {} }, vetOnce],
    then: {
        messages: [],
        logIncludes: [{ step: 1, outcome: 'accepted', calls: [{ target: 'Checks.vet', result: true, stub: 'Checks.vet', stubSha256: null }] }],
        steps: [{ step: 2, outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'cleared', reason: 'The applicant is not cleared' }, calls: [{ target: 'Checks.vet', result: false, stub: 'Checks.vet', stubSha256: '?H' }] }],
        stubs: [{ operation: 'Checks.vet', author: 'default', file: null }, { operation: 'Checks.vet', author: 'agent', sha256: '?H' }],
    },
});

// ---- R11.1, R11.5: a stub a prompt answers, with the answers the case records -------------

const NOTIFY_PROMPT = 'Write the message sent to customer {customerId}, in one sentence: {message}\n';
const NOTIFY = 'NotificationService.notifyCustomer';
const refundGiven = () => ({ ...ordersGiven(order('d5', 'draft', [line('f5', 'a1', 2, 100)], { customer: 'c1' }), payment('b5', 'd5', 'pending')), files: { 'orders.stubs/NotificationService.notifyCustomer.prompt.md': NOTIFY_PROMPT } });
const notifyRefund = (answers) => ({ invoke: { command: 'NotifyPaymentRefund', operation: 'Notify customer of refund', arguments: { paymentId: id('b5') }, ...(answers ? { answers } : {}) } });
const refundCall = { target: NOTIFY, arguments: { customerId: id('c1'), message: 'Your refund has been processed' } };

add({
    id: '11.26-a-prompt-answers-a-call',
    title: 'A prompt stub answers a service call with the text a model wrote: the call records it, the stub is listed with the author inferred, and replaying or re-executing the log asks nobody',
    rules: ['R11.1', 'R11.5', 'R11.7', 'R11.9', 'R12.8', 'R12.9'],
    model: 'orders',
    given: refundGiven(),
    when: [notifyRefund({ [NOTIFY]: 'Your refund is on its way.' }), { replay: {} }, { reexecute: {} }],
    then: {
        messages: [],
        steps: [{ step: 1, outcome: 'accepted', calls: [{ ...refundCall, result: 'Your refund is on its way.', stub: NOTIFY, stubSha256: '?H' }], events: [{ name: 'PaymentRefundNotified' }] }],
        stubs: [{ operation: NOTIFY, file: 'orders.stubs/NotificationService.notifyCustomer.prompt.md', author: 'inferred', sha256: '?H' }],
    },
});

add({
    id: '11.27-a-prompt-without-a-model',
    title: 'Where the run has no model, a prompt stub does not act: the default stub answers the call, and is the one listed',
    rules: ['R11.1', 'R11.6', 'R11.7'],
    model: 'orders',
    given: refundGiven(),
    when: [{ report: {} }, notifyRefund()],
    then: {
        absentReport: ['stub file orders.stubs/NotificationService.notifyCustomer.prompt.md'],
        steps: [{ step: 1, outcome: 'accepted', calls: [{ ...refundCall, result: null, stub: NOTIFY, stubSha256: null }] }],
        stubs: [{ operation: NOTIFY, author: 'default', file: null }],
    },
});

const dossier = (tag = 'd1', extra = {}) => ({ $entity: 'Dossier', $id: id(tag), subject: 'Subject A', verdict: null, wording: null, note: null, weight: 0, ...extra });
const DOSSIER = key('Dossier', 'd1');
const reviewerFiles = { 'reviewing.stubs/Reviewer.verdict.prompt.md': 'Is {subject} cleared or flagged?\n', 'reviewing.stubs/Reviewer.wording.prompt.md': 'Describe {subject} in a few words.\n', 'reviewing.stubs/Reviewer.note.prompt.md': 'A note about {subject}.\n' };
const bySubject = { subject: 'Subject A' };

add({
    id: '11.28-what-a-prompt-answers',
    title: 'A prompt answers with one value of an enum, a text, or a value of one text, written under its member; each answer is the call’s result and what the operation assigns',
    rules: ['R11.1', 'R11.5', 'R11.7'],
    model: 'reviewing',
    given: { add: [dossier()], files: reviewerFiles },
    when: [
        { invoke: { command: 'JudgeDossier', operation: 'Judge a dossier', arguments: { dossierId: id('d1') }, answers: { 'Reviewer.verdict': 'flagged' } } },
        { invoke: { command: 'WordDossier', operation: 'Word a dossier', arguments: { dossierId: id('d1') }, answers: { 'Reviewer.wording': 'A careful subject', 'Reviewer.note': 'Seen twice this year' } } },
        { reexecute: {} },
    ],
    then: {
        messages: [],
        steps: [
            { step: 1, outcome: 'accepted', calls: [{ target: 'Reviewer.verdict', arguments: bySubject, result: 'flagged', stub: 'Reviewer.verdict' }], changes: [{ target: DOSSIER, path: 'verdict', from: null, to: 'flagged' }] },
            { step: 2, outcome: 'accepted', calls: [{ target: 'Reviewer.wording', arguments: bySubject, result: 'A careful subject', stub: 'Reviewer.wording' }, { target: 'Reviewer.note', arguments: bySubject, result: { text: 'Seen twice this year' }, stub: 'Reviewer.note' }] },
        ],
        state: [{ instance: DOSSIER, slots: { verdict: 'flagged', wording: 'A careful subject', note: { text: 'Seen twice this year' } } }],
        stubs: [{ operation: 'Reviewer.verdict', author: 'inferred' }, { operation: 'Reviewer.wording', author: 'inferred' }, { operation: 'Reviewer.note', author: 'inferred' }],
    },
});

add({
    id: '11.29-an-answer-that-is-no-value-of-the-enum',
    title: 'An answer that is none of the enum’s values is asked again once; a second one rejects the step as a stub-error, the call recorded without a result',
    rules: ['R11.1', 'R11.5', 'R2.9'],
    model: 'reviewing',
    given: { add: [dossier(), dossier('d2')], files: reviewerFiles },
    when: [
        { invoke: { command: 'JudgeDossier', operation: 'Judge a dossier', arguments: { dossierId: id('d1') }, answers: { 'Reviewer.verdict': ['probably fine', 'cleared'] } } },
        { invoke: { command: 'JudgeDossier', operation: 'Judge a dossier', arguments: { dossierId: id('d2') }, answers: { 'Reviewer.verdict': ['probably fine', 'who knows'] } } },
    ],
    then: {
        steps: [
            { step: 1, outcome: 'accepted', calls: [{ target: 'Reviewer.verdict', arguments: bySubject, result: 'cleared', stub: 'Reviewer.verdict' }] },
            { step: 2, outcome: 'rejected', rejection: { kind: 'stub-error', reasonMentions: ['Reviewer.verdict'] }, calls: [{ target: 'Reviewer.verdict', arguments: bySubject, result: null, stub: 'Reviewer.verdict' }], events: [] },
        ],
        state: [{ instance: DOSSIER, slots: { verdict: 'cleared' } }, { instance: key('Dossier', 'd2'), slots: { verdict: null } }],
    },
});

add({
    id: '11.30-a-prompt-for-what-no-text-answers',
    title: 'A prompt for an operation that returns a number is reported and not used: the default stub answers',
    rules: ['R11.1', 'R11.9', 'R11.6'],
    codes: ['OPS-W15'],
    model: 'reviewing',
    given: { add: [dossier()], files: { 'reviewing.stubs/Reviewer.weight.prompt.md': 'How heavy is {subject}?\n' } },
    when: [{ report: {} }, { invoke: { command: 'WeighDossier', operation: 'Weigh a dossier', arguments: { dossierId: id('d1') }, answers: { 'Reviewer.weight': '12' } } }],
    then: {
        report: [{ element: 'stub file reviewing.stubs/Reviewer.weight.prompt.md', codes: ['OPS-W15'] }],
        steps: [{ step: 1, outcome: 'accepted', calls: [{ target: 'Reviewer.weight', arguments: bySubject, result: '?W', stub: 'Reviewer.weight', stubSha256: null }] }],
        stubs: [{ operation: 'Reviewer.weight', author: 'default', file: null }],
    },
});

// ---- R12.9: re-executing an exact log ---------------------------------

const swapStep = (valueTo, extra = {}) => ({ step: 1, at: at('08:00'), kind: 'command', outcome: 'accepted', about: ref('Counter', 1), operation: 'Swap', command: { name: 'Swap', arguments: { commandId: id('e34'), counterNumber: 1 } }, changes: [{ target: ref('Counter', 1), path: 'a', from: 1, to: 2 }, { target: ref('Counter', 1), path: 'b', from: 2, to: 1 }, { target: ref('Counter', 1), path: 'value', from: 0, to: valueTo }], events: [{ id: id('ef1'), name: 'Swapped', payload: { number: 1 } }], calls: [], defects: [], alerts: [], ...extra });

add({
    id: '12.10-re-executing-a-run',
    title: 'Re-executing the interpreter’s own log, a reaction included, gives the same steps and the same individuals',
    rules: ['R12.9', 'R1.9'],
    model: 'orders',
    given: ordersGiven(),
    when: [
        placeOrder(),
        { expect: { steps: [{ step: 1, outcome: 'accepted', about: 'Order:?O' }] } },
        { invoke: { command: 'ProcessPayment', operation: 'Process payment for an order', arguments: { orderId: '?O', method: 'creditCard' } } },
        { expect: { steps: [{ step: 1 }, { step: 2, outcome: 'accepted', about: 'Payment:?Y' }] } },
        { invoke: { command: 'CapturePayment', operation: 'Capture a payment', arguments: { paymentId: '?Y' } } },
        { invoke: { command: 'ConfirmOrder', operation: 'Confirm an order after payment', arguments: { orderId: '?O' } } },
        { runUntilQuiet: {} },
        { reexecute: {} },
    ],
    then: { messages: [], logIncludes: [{ operation: 'Notify customer when order is confirmed', outcome: 'accepted', causedBy: { step: 4, event: 'OrderConfirmed' } }] },
});

add({
    id: '12.11-re-executing-a-generated-history',
    title: 'A history the generator wrote, with identities drawn by its own streams, is re-executed by the interpreter to the same steps and individuals',
    rules: ['R12.9'],
    model: 'publishing',
    given: {},
    when: [
        { generate: { scenario: scenario('PublishingSpring', 'publishing.domain', 14, { from: '2026-03-01', to: '2026-06-01' }, '2026-06-01T00:00:00Z', [{ entity: 'Article', count: 50 }], [{ kind: 'mix', machine: 'Article.ArticleLifecycle', values: { draft: 0.2, review: 0.3, published: 0.5 } }]), seed: 14 } },
        { reexecute: {} },
    ],
    then: { steps: [], messages: [] },
});

add({
    id: '12.12-a-step-that-records-a-wrong-change',
    title: 'An exact log whose swap records a value the swap does not give: re-execution stops at that step, on its changes',
    rules: ['R12.9'],
    codes: ['OPS-R04'],
    model: 'counters',
    given: { add: [C1({ a: 2, b: 1, value: 5 })], log: [swapStep(5)] },
    when: [{ reexecute: {} }],
    then: { messages: [{ code: 'OPS-R04', step: 1, member: 'changes' }] },
});

add({
    id: '12.13-a-reaction-at-the-wrong-instant',
    title: 'An exact log whose reactions run a minute after the event, though the run’s latency is zero: re-execution stops at the first, on its instant',
    rules: ['R12.9', 'R6.5'],
    codes: ['OPS-R04'],
    model: 'dispatch',
    given: {
        add: [{ $entity: 'Parcel', $id: id('a6'), label: 'parcel', status: 'shipped', senderNotified: true, receiverNotified: true }],
        log: [
            { step: 1, at: at('08:50'), kind: 'command', outcome: 'accepted', about: ref('Parcel', 'a6'), operation: 'Ship a parcel', command: { name: 'ShipParcel', arguments: { parcelId: id('a6') } }, transition: { machine: 'ParcelLifecycle', from: 'created', to: 'shipped' }, changes: [{ target: ref('Parcel', 'a6'), path: 'status', from: 'created', to: 'shipped' }], events: [{ id: id('ee1'), name: 'ParcelShipped', payload: { parcelId: id('a6') } }], calls: [], defects: [], alerts: [] },
            { step: 2, at: at('08:51'), kind: 'command', outcome: 'accepted', about: ref('Parcel', 'a6'), operation: 'Notify the sender', command: { name: 'NotifySender', arguments: { parcelId: id('a6') } }, causedBy: { step: 1, event: id('ee1') }, changes: [{ target: ref('Parcel', 'a6'), path: 'senderNotified', from: false, to: true }], events: [{ id: id('ee2'), name: 'SenderNotified', payload: { parcelId: id('a6') } }], calls: [], defects: [], alerts: [] },
            { step: 3, at: at('08:51'), kind: 'command', outcome: 'accepted', about: ref('Parcel', 'a6'), operation: 'Notify the receiver', command: { name: 'NotifyReceiver', arguments: { parcelId: id('a6') } }, causedBy: { step: 1, event: id('ee1') }, changes: [{ target: ref('Parcel', 'a6'), path: 'receiverNotified', from: false, to: true }], events: [{ id: id('ee3'), name: 'ReceiverNotified', payload: { parcelId: id('a6') } }], calls: [], defects: [], alerts: [] },
        ],
    },
    when: [{ reexecute: {} }],
    then: { messages: [{ code: 'OPS-R04', step: 2, member: 'at' }] },
});

add({
    id: '12.14-individuals-the-log-does-not-lead-to',
    title: 'An exact log every step of which re-executes alike, but whose individuals hold a value other than the one its last step set: re-execution names the instance and slot',
    rules: ['R12.9', 'R1.10'],
    codes: ['OPS-R04'],
    model: 'counters',
    given: { add: [C1({ a: 2, b: 1, value: 9 })], log: [swapStep(2)] },
    when: [{ reexecute: {} }],
    then: { messages: [{ code: 'OPS-R04', instance: CK, slot: 'value' }] },
});

// ---- R12.10: the read set, and acceptance tests exported from a run -------

const bound = name => ({ $bind: name });
const fromNow = offset => ({ $now: offset });
const confirmD1 = { invoke: { command: 'ConfirmOrder', operation: 'Confirm an order after payment', arguments: { orderId: id('d1') } } };
const payD1 = { invoke: { command: 'ProcessPayment', operation: 'Process payment for an order', arguments: { orderId: id('d1'), method: 'creditCard' } } };
const captureY = { invoke: { command: 'CapturePayment', operation: 'Capture a payment', arguments: { paymentId: '?Y' } } };
const ORDER = ref('Order', 'd1');
const PAYMENT = { $ref: 'Payment', id: '?Y' };
const notCaptured = 'An order is only confirmed once its payment has been captured';

add({
    id: '12.15-the-read-set-of-a-step',
    title: 'Each exact step records what it read: the instance it resolved, a class a resolves from an instance ranged over (even finding nothing), the instances an invariant checked after the effects binds and reaches; not an instance whose identity alone a path reads',
    rules: ['R12.10', 'R2.7', 'R5.1', 'R5.3'],
    model: 'orders',
    given: ordersGiven(O1('draft')),
    when: [confirmD1, payD1, { expect: { steps: [{ step: 1, outcome: 'rejected' }, { step: 2, outcome: 'accepted', about: 'Payment:?Y' }] } }, captureY, confirmD1, { runUntilQuiet: {} }],
    then: {
        steps: [
            { step: 1, outcome: 'rejected', reads: [O, { all: 'Payment' }] },
            { step: 2, outcome: 'accepted' },
            // the payment's invariant bankTransferMinimum binds its order (R5.3)
            { step: 3, outcome: 'accepted', reads: ['Payment:?Y', O] },
            // the order's invariant productMustBeAvailable, evaluated after the effects, follows each line to its product (R5.1)
            { step: 4, outcome: 'accepted', reads: [O, { all: 'Payment' }, P1] },
            // its call passes Order.customer.id: the identity the reference holds, not the customer
            { step: 5, outcome: 'accepted', operation: 'Notify customer when order is confirmed', reads: [O] },
        ],
    },
});

add({
    id: '12.16-a-run-exported-as-acceptance-tests',
    title: 'The confirmation run exported: one test per exact step, its given the read set, its then the model’s decision with drawn identities bound and instants relative to the clock (the step’s own instant always so, another the given holds literal), the reaction both a cause and a test; every test passes',
    rules: ['R12.10', 'R2.20', 'R6.5'],
    model: 'orders',
    given: ordersGiven(O1('draft')),
    when: [
        confirmD1, payD1,
        { expect: { steps: [{ step: 1, outcome: 'rejected' }, { step: 2, outcome: 'accepted', about: 'Payment:?Y' }] } },
        confirmD1, captureY, confirmD1, { runUntilQuiet: {} },
        { exportTests: {} },
        { runTests: {} },
    ],
    then: {
        acceptance: {
            stubs: [],
            tests: [
                {
                    given: { at: T0, complete: true, instances: [O] },
                    steps: [{
                        step: 1,
                        when: { command: 'ConfirmOrder', operation: 'Confirm an order after payment', arguments: { orderId: id('d1') }, runUntilQuiet: null },
                        then: { outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'paymentMustBeCaptured', reason: notCaptured, unknown: true }, transitions: [], changes: [], events: [] },
                    }],
                },
                {
                    given: { at: T0, complete: true },
                    steps: [{
                        step: 2,
                        when: { command: 'ProcessPayment', arguments: { orderId: id('d1'), method: 'creditCard' } },
                        then: {
                            outcome: 'accepted',
                            created: [{ $ref: 'Payment', id: bound('?pay') }],
                            transitions: [{ about: { $ref: 'Payment', id: bound('?pay') }, machine: 'PaymentLifecycle', from: '[*]', to: 'pending' }],
                            events: [{ name: 'PaymentProcessed', id: null, payload: { paymentId: bound('?pay'), orderId: id('d1'), method: 'creditCard', processedAt: fromNow('+0s') } }],
                        },
                    }],
                },
                {
                    given: { complete: true, instances: [O, 'Payment:?Y'] },
                    steps: [{ step: 3, then: { outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'paymentMustBeCaptured', reason: notCaptured } } }],
                },
                {
                    given: { complete: true, instances: ['Payment:?Y', O] },
                    steps: [{
                        step: 4,
                        when: { command: 'CapturePayment', arguments: { paymentId: '?Y' } },
                        then: {
                            outcome: 'accepted',
                            transitions: [{ about: PAYMENT, machine: 'PaymentLifecycle', from: 'pending', to: 'captured' }],
                            changes: [{ target: PAYMENT, path: 'status', from: 'pending', to: 'captured' }],
                            // the given's Payment holds 09:00 (processedAt), but the step's own instant is always written as the clock
                            events: [{ name: 'PaymentCaptured', id: null, payload: { paymentId: '?Y', orderId: id('d1'), capturedAt: fromNow('+0s') } }],
                            calls: [],
                        },
                    }],
                },
                {
                    given: { complete: true, instances: [O, 'Payment:?Y', P1] },
                    steps: [{
                        step: 5,
                        when: { command: 'ConfirmOrder', arguments: { orderId: id('d1') }, runUntilQuiet: true },
                        then: {
                            outcome: 'accepted',
                            transitions: [{ about: ORDER, machine: 'OrderLifecycle', from: 'draft', to: 'confirmed' }],
                            changes: [{ target: ORDER, path: 'status', from: 'draft', to: 'confirmed' }, { target: ORDER, path: 'confirmedAt', from: null, to: fromNow('+0s') }],
                            events: [{ name: 'OrderConfirmed', id: null, payload: { orderId: id('d1'), confirmedAt: fromNow('+0s') } }],
                            causes: [{
                                step: 6,
                                when: { command: 'NotifyOrderConfirmation', arguments: { orderId: id('d1') } },
                                then: { outcome: 'accepted', events: [{ name: 'OrderConfirmationNotified', payload: { orderId: id('d1') } }] },
                            }],
                        },
                    }],
                },
                {
                    given: { complete: true },
                    steps: [{
                        step: 6,
                        when: { command: 'NotifyOrderConfirmation', operation: 'Notify customer when order is confirmed', arguments: { orderId: id('d1') }, runUntilQuiet: null },
                        then: {
                            outcome: 'accepted', transitions: [], changes: [],
                            calls: [
                                { target: 'NotificationService.notifyCustomer', arguments: { customerId: id('c1'), message: 'Your order has been confirmed' }, result: null, stub: null },
                                { target: 'Shipping.PrepareShipment', arguments: { orderId: id('d1') } },
                            ],
                            events: [{ name: 'OrderConfirmationNotified', payload: { orderId: id('d1') } }],
                            causes: null,
                        },
                    }],
                },
            ],
        },
        testResults: [{ passed: true }, { passed: true }, { passed: true }, { passed: true }, { passed: true }, { passed: true }],
    },
});

const KA = key('Account', '81');
const ACCOUNT = ref('Account', '81');
const NEW_ACCOUNT = { $ref: 'Account', id: bound('?acc') };
const freeze81 = { invoke: { command: 'FreezeAccount', operation: 'Freeze', arguments: { accountId: id('81') } } };

add({
    id: '12.17-a-test-asserts-only-the-models-words',
    title: 'Exported refusals keep the model’s words only, a precondition’s rejects text and no interpreter’s reason; a command identity that designates nothing is left out, one that designates the target kept; a repository finder reads its class whole',
    rules: ['R12.10', 'R2.20', 'R3.9'],
    model: 'accounts',
    given: { add: [K('81', 'Owner One', 100)], run: accountsRun },
    when: [
        freeze81, freeze81,
        { invoke: { command: 'OpenAccount', operation: 'Open an account', arguments: { commandId: id('e3a'), owner: 'Owner One' } } },
        { invoke: { command: 'OpenAccount', operation: 'Open an account', arguments: { commandId: id('e3b'), owner: 'Owner Four' } } },
        { expect: { steps: [{ step: 1, reads: [KA] }, { step: 2, reads: [KA] }, { step: 3, reads: [{ all: 'Account' }] }, { step: 4, reads: [{ all: 'Account' }] }] } },
        { exportTests: {} },
        { runTests: {} },
    ],
    then: {
        acceptance: {
            tests: [
                {
                    given: { at: T0, complete: true, instances: [KA], run: { horizon: '2026-12-31T00:00:00Z' } },
                    steps: [{
                        step: 1,
                        when: { command: 'FreezeAccount', operation: 'Freeze', arguments: { accountId: id('81') } },
                        then: {
                            outcome: 'accepted',
                            transitions: [{ about: ACCOUNT, machine: 'AccountLifecycle', from: 'open', to: 'frozen' }],
                            changes: [{ target: ACCOUNT, path: 'status', from: 'open', to: 'frozen' }],
                            events: [{ name: 'Frozen', id: null, payload: { accountId: id('81') } }],
                            calls: [],
                        },
                    }],
                },
                {
                    given: { complete: true, instances: [KA], state: [{ instance: KA, slots: { status: 'frozen' } }] },
                    steps: [{ step: 2, then: { outcome: 'rejected', rejection: { kind: 'not-in-state', machine: 'AccountLifecycle', state: 'frozen', from: ['open'], reason: null }, transitions: [], changes: [], events: [] } }],
                },
                {
                    given: { complete: true, instances: [KA] },
                    steps: [{
                        step: 3,
                        when: { command: 'OpenAccount', arguments: { owner: 'Owner One', commandId: null } },
                        then: { outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'oneAccountPerOwner', reason: 'An owner holds one account' }, events: [] },
                    }],
                },
                {
                    given: { complete: true, instances: [KA] },
                    steps: [{
                        step: 4,
                        when: { command: 'OpenAccount', operation: 'Open an account', arguments: { owner: 'Owner Four', commandId: null } },
                        then: {
                            outcome: 'accepted',
                            created: [NEW_ACCOUNT],
                            transitions: [{ about: NEW_ACCOUNT, machine: 'AccountLifecycle', from: '[*]', to: 'open' }],
                            changes: [
                                { target: NEW_ACCOUNT, path: 'owner', from: null, to: 'Owner Four' },
                                { target: NEW_ACCOUNT, path: 'balance', from: null, to: { value: 0, currency: 'EUR' } },
                                { target: NEW_ACCOUNT, path: 'overdraft', from: null, to: 0 },
                                { target: NEW_ACCOUNT, path: 'status', from: null, to: 'open' },
                                { target: NEW_ACCOUNT, path: 'note', from: null, to: null },
                            ],
                            events: [{ name: 'AccountOpened', id: null, payload: { accountId: bound('?acc') } }],
                        },
                    }],
                },
            ],
        },
        testResults: [{ passed: true }, { passed: true }, { passed: true }, { passed: true }],
    },
});


add({
    id: '12.18-a-stubs-result-is-given-not-asserted',
    title: 'An exported step that calls stubs gives their results, the written stub’s and a default one’s, as answers; its then lists the calls by target and arguments, and what the model made of the results literally; the test passes',
    rules: ['R12.10', 'R11.7'],
    model: 'vetting',
    given: {
        add: [request('c7')],
        stubs: { 'Checks.score': { file: 'vetting.stubs/Checks.score.ts', author: 'agent', source: "import type { Checks_score } from '../vetting.stub-types.ts';\n\nconst score: Checks_score = () => 7;\nexport default score;\n" } },
    },
    when: [
        { invoke: { command: 'ScoreRequest', operation: 'Score a request', arguments: { requestId: id('c7') } } },
        { exportTests: {} },
        { runTests: {} },
    ],
    then: {
        acceptance: {
            stubs: [{ operation: 'Checks.score', author: 'agent', file: 'vetting.stubs/Checks.score.ts' }],
            tests: [{
                given: {
                    complete: true,
                    instances: [RQ],
                    answers: [{ target: 'Checks.score', arguments: byApplicant, result: 7 }, { target: 'Checks.reference', arguments: byApplicant, result: '?U' }],
                },
                steps: [{
                    step: 1,
                    when: { command: 'ScoreRequest', arguments: { requestId: id('c7') } },
                    then: {
                        outcome: 'accepted',
                        calls: [
                            { target: 'Checks.score', arguments: byApplicant, result: null, stub: null },
                            { target: 'Checks.reference', arguments: byApplicant, result: null },
                            { target: 'Checks.log', arguments: byApplicant, result: null },
                        ],
                        changes: [{ target: REQUEST, path: 'score', from: 0, to: 7 }, { target: REQUEST, path: 'reference', from: null, to: '?U' }],
                        events: [{ name: 'RequestScored', payload: { requestId: id('c7') } }],
                    },
                }],
            }],
        },
        testResults: [{ passed: true }],
    },
});

const COUNTER = ref('Counter', 1);
const swapTest = (name, changes) => ({
    name,
    given: { at: T0, complete: true, individuals: [C1({ value: 0 })] },
    steps: [{
        step: 1,
        when: { command: 'Swap', operation: 'Swap', arguments: { counterNumber: 1 } },
        then: { outcome: 'accepted', transitions: [], changes, events: [{ name: 'Swapped', payload: { number: 1 } }], calls: [] },
    }],
});
const swapChanges = [{ target: COUNTER, path: 'a', from: 1, to: 2 }, { target: COUNTER, path: 'b', from: 2, to: 1 }, { target: COUNTER, path: 'value', from: 0, to: 2 }];

add({
    id: '12.19-running-acceptance-tests',
    title: 'A test passes when its then lists what the step does; one whose then leaves a change out fails on its changes, every list being closed',
    rules: ['R12.10'],
    model: 'counters',
    given: {},
    when: [{ runTests: { tests: [swapTest('a swap, every change listed', swapChanges), swapTest('a swap, its value left out', swapChanges.slice(0, 2))] } }],
    then: { testResults: [{ passed: true }, { passed: false, step: 1, member: 'changes' }] },
});

add({
    id: '12.20-an-inexact-step-is-not-exported',
    title: 'A history whose first step is not exact exports a test of its second only, a warning naming the first, the given computed back from the individuals through the second',
    rules: ['R12.10', 'R1.10'],
    model: 'counters',
    given: {
        add: [C1({ a: 1, b: 2, value: 1 })],
        log: [
            swapStep(2, { exact: false }),
            { step: 2, at: at('08:30'), kind: 'command', outcome: 'accepted', about: COUNTER, operation: 'Swap', command: { name: 'Swap', arguments: { commandId: id('e35'), counterNumber: 1 } }, changes: [{ target: COUNTER, path: 'a', from: 2, to: 1 }, { target: COUNTER, path: 'b', from: 1, to: 2 }, { target: COUNTER, path: 'value', from: 2, to: 1 }], events: [{ id: id('ef2'), name: 'Swapped', payload: { number: 1 } }], calls: [], defects: [], alerts: [] },
        ],
    },
    when: [{ exportTests: {} }],
    then: {
        exportProblems: [{ severity: 'warning', step: 1 }],
        acceptance: {
            tests: [{
                given: { at: at('08:30'), instances: [CK], state: [{ instance: CK, slots: { a: 2, b: 1, value: 2 } }] },
                steps: [{
                    step: 2,
                    when: { command: 'Swap', arguments: { counterNumber: 1, commandId: null } },
                    then: { outcome: 'accepted', changes: [{ target: COUNTER, path: 'a', from: 2, to: 1 }, { target: COUNTER, path: 'b', from: 1, to: 2 }, { target: COUNTER, path: 'value', from: 2, to: 1 }] },
                }],
            }],
        },
    },
});

const CANCELLED_AT = { target: O, path: 'cancelledAt' };
const LAMP_STOCK = { target: P1, path: 'stockQuantity' };
const ORDER_STATUS = { target: O, path: 'status' };

add({
    id: '12.21-what-an-inexact-step-may-have-set',
    title: 'Before an inexact cancellation, the slots not known are those its operation may have set, read from the model: the order’s cancelledAt, and the stock its restock reaches on another instance; not the state field it logged. A test exported before it and a fork at that point name the same slots',
    rules: ['R12.10', 'R12.7'],
    model: 'orders',
    given: {
        ...ordersGiven(O1('cancelled')),
        log: [
            { step: 1, at: at('08:30'), kind: 'command', outcome: 'rejected', about: ORDER, operation: 'Confirm an order after payment', command: { name: 'ConfirmOrder', arguments: { orderId: id('d1') } }, rejection: { kind: 'precondition', precondition: 'paymentMustBeCaptured', reason: notCaptured, unknown: true, unresolved: ['Payment'] } },
            { step: 2, at: at('08:45'), kind: 'command', outcome: 'accepted', exact: false, about: ORDER, operation: 'Cancel an order', command: { name: 'CancelOrder', arguments: { orderId: id('d1'), reason: 'changed mind' } }, transition: { machine: 'OrderLifecycle', from: 'draft', to: 'cancelled' }, changes: [{ target: ORDER, path: 'status', from: 'draft', to: 'cancelled' }], events: [{ id: id('ef3'), name: 'OrderCancelled', payload: { orderId: id('d1') } }] },
        ],
    },
    when: [
        { exportTests: {} },
        { cursor: 1 },
        { edit: { op: 'set', target: key('Customer', 'c1'), path: 'name', value: 'Customer Renamed' } },
    ],
    then: {
        exportProblems: [{ severity: 'warning', step: 2 }],
        acceptance: {
            tests: [{
                given: { at: at('08:30'), complete: false, state: [{ instance: O, slots: { status: 'draft' } }], notKnown: { includes: [CANCELLED_AT, LAMP_STOCK], excludes: [ORDER_STATUS] } },
                steps: [{ step: 1, then: { outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'paymentMustBeCaptured', reason: notCaptured, unknown: true } } }],
            }],
        },
        fork: { parent: { step: 1 }, steps: [{ step: 1, outcome: 'rejected' }, { step: 2, kind: 'edit' }], notKnown: { includes: [CANCELLED_AT, LAMP_STOCK], excludes: [ORDER_STATUS] } },
    },
});

const PARCEL = ref('Parcel', 'a6');
const T0_1 = '2026-03-02T09:01:00Z';
const latentDispatch = {
    model: 'dispatch',
    given: { add: [{ $entity: 'Parcel', $id: id('a6'), label: 'parcel', status: 'created', senderNotified: false, receiverNotified: false }], run: { options: { reactionLatency: '1min' } } },
    run: [
        { invoke: { command: 'ShipParcel', operation: 'Ship a parcel', arguments: { parcelId: id('a6') } } },
        { runUntil: T0_1 },
        { expect: { steps: [{ step: 1, at: T0, outcome: 'accepted' }, { step: 2, at: T0_1, operation: 'Notify the sender' }, { step: 3, at: T0_1, operation: 'Notify the receiver' }] } },
    ],
};
const notified = (step, command, path) => ({
    step,
    when: { command, arguments: { parcelId: id('a6') } },
    then: { outcome: 'accepted', changes: [{ target: PARCEL, path, from: false, to: true }] },
});
const shipped = { step: 1, when: { command: 'ShipParcel', arguments: { parcelId: id('a6') }, runUntilQuiet: null }, then: { outcome: 'accepted', transitions: [{ about: PARCEL, machine: 'ParcelLifecycle', from: 'created', to: 'shipped' }], causes: null } };

add({
    id: '12.22-reactions-after-a-latency-in-a-sequence',
    title: 'Reactions that run a minute after their event are not its causes: exported one per step, each is a test at its own instant; exported as a sequence, they are one runUntil whose then lists them',
    rules: ['R12.10', 'R7.6', 'R6.5'],
    model: latentDispatch.model,
    given: latentDispatch.given,
    when: [
        ...latentDispatch.run,
        { exportTests: { sequence: true } },
        { expect: { acceptance: { tests: [{ given: { at: T0 }, steps: [shipped, { step: null, when: { runUntil: T0_1, command: null }, then: { outcome: null, transitions: [], changes: [], events: [], causes: [notified(2, 'NotifySender', 'senderNotified'), notified(3, 'NotifyReceiver', 'receiverNotified')] } }] }] } } },
        { exportTests: {} },
    ],
    then: {
        acceptance: {
            tests: [
                { given: { at: T0 }, steps: [shipped] },
                { given: { at: T0_1, state: [{ instance: key('Parcel', 'a6'), slots: { status: 'shipped', senderNotified: false } }] }, steps: [notified(2, 'NotifySender', 'senderNotified')] },
                { given: { at: T0_1, state: [{ instance: key('Parcel', 'a6'), slots: { senderNotified: true, receiverNotified: false } }] }, steps: [notified(3, 'NotifyReceiver', 'receiverNotified')] },
            ],
        },
    },
});

add({
    id: '12.23-a-sequence-run-back',
    title: 'The same run exported as a sequence passes: the runUntil runs the reactions the shipment armed, once',
    rules: ['R12.10', 'R7.6'],
    model: latentDispatch.model,
    given: latentDispatch.given,
    when: [...latentDispatch.run, { exportTests: { sequence: true } }, { runTests: {} }],
    then: { testResults: [{ passed: true }] },
});

add({
    id: '12.24-a-logged-transition-keeps-the-state-known',
    title: 'An inexact cancellation that logs its transition and no change: the order’s status stays known before it, from the transition’s from; what else the operation may set is not known',
    rules: ['R12.7', 'R12.10'],
    model: 'orders',
    given: {
        ...ordersGiven(O1('cancelled')),
        log: [
            { step: 1, at: at('08:30'), kind: 'command', outcome: 'rejected', about: ORDER, operation: 'Confirm an order after payment', command: { name: 'ConfirmOrder', arguments: { orderId: id('d1') } }, rejection: { kind: 'precondition', precondition: 'paymentMustBeCaptured', reason: notCaptured, unknown: true, unresolved: ['Payment'] } },
            { step: 2, at: at('08:45'), kind: 'command', outcome: 'accepted', exact: false, about: ORDER, operation: 'Cancel an order', command: { name: 'CancelOrder', arguments: { orderId: id('d1'), reason: 'changed mind' } }, transition: { machine: 'OrderLifecycle', from: 'draft', to: 'cancelled' }, events: [{ id: id('ef6'), name: 'OrderCancelled', payload: { orderId: id('d1') } }] },
        ],
    },
    when: [
        { exportTests: {} },
        { cursor: 1 },
        { edit: { op: 'set', target: key('Customer', 'c1'), path: 'name', value: 'Customer Renamed' } },
    ],
    then: {
        acceptance: {
            tests: [{
                given: { at: at('08:30'), complete: false, state: [{ instance: O, slots: { status: 'draft' } }], notKnown: { includes: [CANCELLED_AT, LAMP_STOCK], excludes: [ORDER_STATUS] } },
                steps: [{ step: 1 }],
            }],
        },
        fork: { parent: { step: 1 }, steps: [{ step: 1, outcome: 'rejected' }, { step: 2, kind: 'edit' }], notKnown: { includes: [CANCELLED_AT, LAMP_STOCK], excludes: [ORDER_STATUS] } },
        state: [{ instance: O, slots: { status: 'draft' } }],
    },
});

// ---- §12 Edits, forks, undo ------------------------------------------------------------------

add({
    id: '12.01-an-edit-is-a-step',
    title: 'A hand edit of the state field: a step of kind edit, no transition, no event, no reaction',
    rules: ['R12.1', 'R12.2'],
    model: 'orders',
    given: ordersGiven(O1('draft')),
    when: [{ edit: { op: 'set', target: O, path: 'status', value: 'confirmed' } }],
    then: { steps: [{ step: 1, kind: 'edit', patch: 0, changes: [{ target: O, path: 'status', from: 'draft', to: 'confirmed' }], transitions: [], events: [] }], agenda: [] },
});

add({
    id: '12.02-a-fork',
    title: 'Invoking at a past step forks a new generation; the parent is unchanged',
    rules: ['R12.4', 'R12.5'],
    model: 'orders',
    given: ordersGiven(),
    when: [
        placeOrder(),
        { expect: { steps: [{ step: 1, outcome: 'accepted', about: 'Order:?O' }] } },
        { invoke: { command: 'ProcessPayment', operation: 'Process payment for an order', arguments: { orderId: '?O', method: 'creditCard' } } },
        { expect: { steps: [{ step: 1 }, { step: 2, outcome: 'accepted', about: 'Payment:?Y' }] } },
        { invoke: { command: 'CapturePayment', operation: 'Capture a payment', arguments: { paymentId: '?Y' } } },
        { cursor: 1 },
        { invoke: { command: 'CancelOrder', operation: 'Cancel an order', arguments: { orderId: '?O' } } },
    ],
    then: {
        parent: { steps: 3 },
        fork: { parent: { step: 1 }, steps: [{ step: 1, command: { name: 'PlaceOrder' } }, { step: 2, command: { name: 'CancelOrder' }, outcome: 'accepted' }] },
    },
});

add({
    id: '12.03-undo',
    title: 'Undo removes the last step',
    rules: ['R12.6'],
    model: 'orders',
    given: ordersGiven(),
    when: [placeOrder(), { undo: {} }],
    then: { steps: [], state: [{ count: { entity: 'Order', is: 0 } }], agenda: [] },
});

// ---------------------------------------------------------------------------
// Models in parsed form, checks, coverage
// ---------------------------------------------------------------------------

const dir = mkdtempSync(join(tmpdir(), 'opsem-'));
const parseDsl = (name, dsl) => {
    const file = join(dir, `${name}.domain`);
    writeFileSync(file, dsl);
    let out;
    let err = '';
    try {
        out = execFileSync('node', [parserCli, 'parse', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
        err = String(e.stderr ?? e.message);
    }
    // the parser prints its JSON even past a recoverable syntax error: the validator's errors decide
    try {
        execFileSync('node', [parserCli, 'validate', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
        const errors = String(e.stdout ?? '').split('\n').filter(l => l.includes('[error]'));
        if (errors.length) err += errors.join('\n');
    }
    return { json: out ? JSON.parse(out) : undefined, err };
};

const problems = [];
if (parse) {
    const parsesAhead = [];
    for (const [name, m] of Object.entries(models)) {
        const source = m.file ? readFileSync(join(here, m.file), 'utf8') : m.dsl;
        const r = parseDsl(name, source);
        const ok = r.json && !/parse errors|\[error\]/i.test(r.err);
        if (ok) m.parsed = r.json;
        // a model written with a language change of Appendix A parses only once the parser has it
        if (m.after) {
            if (ok) parsesAhead.push(`${name} (${m.after})`);
        } else if (!ok) problems.push(`model ${name} does not parse: ${r.err.split('\n').slice(0, 4).join(' | ')}`);
    }
    if (parsesAhead.length) console.log(`models written with a language change that this parser already reads: ${parsesAhead.join(', ')}`);
}
const specyCli = join(metamodels, 'src/langium/specy-domain/out/cli/specy.js');
if (parse && existsSync(specyCli)) {
    for (const c of cases) {
        for (const a of c.when) {
            if (!a.generate) continue;
            const sc = a.generate.scenario;
            const folder = join(dir, `scenario-${c.id}`);
            mkdirSync(folder, { recursive: true });
            writeFileSync(join(folder, sc.domain), models[c.model].dsl);
            const file = join(folder, `${sc.name}.synth.json`);
            writeFileSync(file, JSON.stringify(sc));
            try {
                execFileSync('node', [specyCli, 'validate', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
            } catch (e) {
                problems.push(`case ${c.id}: its scenario does not validate: ${String(e.stdout ?? e.stderr ?? e.message).split('\n').slice(0, 3).join(' | ')}`);
            }
        }
    }
}
rmSync(dir, { recursive: true, force: true });

// every given state is a generation's content: wrapped in a minimal generation, it passes the contract's validator
const fixtures = {
    'orders-base': { model: 'orders', description: 'Three customers (active, suspended, closed) and two products (one available, one not). The customers’ e-mail is left out, not held (R1.3): no rule reads it, and the suite carries no e-mail address.', individuals: ordersBase },
    'shop-base': { model: 'shop', description: 'orders-base in context Ordering, and the Storefront’s copies of the two products.', individuals: shopBase },
};
const documentJs = join(metamodels, 'src/langium/specy-domain/out/formats/generation/document.js');
let validated = false;
if (existsSync(documentJs)) {
    const { validateGeneration } = await import(pathToFileURL(documentJs).href);
    for (const c of cases) {
        for (const d of validateGeneration(givenGeneration(c, fixtures)).filter(d => d.severity === 'error')) problems.push(`case ${c.id}: its given state is not a valid generation: ${d.code ?? ''} ${d.message}`);
    }
    validated = true;
}

// orders+ carries the orders module verbatim (Appendix B): its additions follow the module's last declaration
const ordersText = readFileSync(join(here, models.orders.file), 'utf8');
const ordersModule = ordersText.slice(ordersText.indexOf('module Orders'), ordersText.lastIndexOf('}')).trimEnd();
if (!readFileSync(join(here, models.shop.file), 'utf8').includes(ordersModule)) problems.push(`${models.shop.file} no longer carries the Orders module of ${models.orders.file} verbatim`);

// rules of §2 to §8 and codes of §10, read from the document
const doc = readFileSync(join(root, 'docs/OPERATION_SEMANTICS.md'), 'utf8');
const rules = [...new Set([...doc.matchAll(/\*\*(R[2-8]\.\d+)\b/g)].map(m => m[1]))];
const codes = [...new Set([...doc.matchAll(/^\| (OPS-[NSWDR]\d\d) \|/gm)].map(m => m[1]))].filter(c => !new RegExp(`^\\| ${c} \\| retired`, 'm').test(doc));
const coverage = { bySection: {}, rules: {}, codes: {}, operations: {} };
for (const c of cases) {
    const section = c.id.split('.')[0];
    coverage.bySection[section] = (coverage.bySection[section] ?? 0) + 1;
    for (const r of c.rules ?? []) (coverage.rules[r] ??= []).push(c.id);
    for (const k of c.codes ?? []) (coverage.codes[k] ??= []).push(c.id);
    for (const o of c.operations ?? []) (coverage.operations[o] ??= []).push(c.id);
}
for (const r of rules) if (!coverage.rules[r]) problems.push(`rule ${r} is named by no case`);
for (const k of codes) if (!coverage.codes[k]) problems.push(`code ${k} is produced by no case`);
const ordersOperations = ['Place a new order', 'Confirm an order after payment', 'Cancel an order', 'Ship a confirmed order', 'Deliver a shipped order', 'Cancel an order on payment failure', 'Notify customer when order is confirmed', 'Notify customer of delivery', 'Process payment for an order', 'Capture a payment', 'Refund a captured payment', 'Handle payment failure', 'Notify customer of refund', 'increase', 'computeTotal', 'restock', 'notifyCustomer'];
for (const o of ordersOperations) if (!coverage.operations[o]) problems.push(`orders operation ${o} runs in no case`);
// each command operation of the orders model is an accepted step that some case expects, by its label or its command
const handled = [...ordersText.matchAll(/"([^"]+)" on (\w+)/g)].map(m => ({ label: m[1], command: m[2] }));
const acceptedSteps = cases
    .filter(c => c.model === 'orders' || c.model === 'shop')
    .flatMap(c => [...(c.then.steps ?? []), ...c.when.flatMap(a => a.expect?.steps ?? [])].map(s => ({ s, c })))
    .filter(({ s }) => s.outcome === 'accepted');
for (const h of handled) {
    const byStep = acceptedSteps.some(({ s }) => s.operation === h.label || s.command?.name === h.command);
    const byInvoke = cases.some(c => (c.model === 'orders' || c.model === 'shop') && c.when.some((a, i) => a.invoke?.operation === h.label && (c.then.steps ?? []).filter(s => s.kind === undefined || s.kind === 'command')[c.when.slice(0, i).filter(b => b.invoke).length]?.outcome === 'accepted'));
    if (!byStep && !byInvoke) problems.push(`no case expects "${h.label}" (${h.command}) accepted`);
}
const ids = new Set();
for (const c of cases) {
    if (ids.has(c.id)) problems.push(`duplicate case ${c.id}`);
    ids.add(c.id);
    if (!models[c.model]) problems.push(`case ${c.id}: unknown model ${c.model}`);
}

const suite = {
    name: 'operation-semantics-conformance',
    version: '1.0',
    semantics: 'OPERATION_SEMANTICS.md 1.0',
    description: 'The acceptance test of the interpreter, normative with OPERATION_SEMANTICS.md (§13). Written by conformance/build-operation-semantics-suite.mjs: edit the script, not this file.',
    conventions: {
        given: 'The state before the case: the fixture’s individuals, then `add`, in the generation’s individuals shape (owned children inside their owner); `log` and `patches` when the case starts from a history; `run` as the generation’s `run` (options and injections); `stubs` by the operation they stand for, with their file, author and source, listed in the generation’s `stubs`; `defaultStubs`, operations a default stub answered in the given log, listed in `stubs` with author `default` (R11.7); `files`, files written next to the generation and not listed, such as a model’s stubs folder (R11.9); clock 2026-03-02T09:00:00Z (a Monday) and seed 7 unless `clock` and `seed` say otherwise. The given recipe has no horizon: a run has one only when `run.options.horizon` gives it. A given state need not be reachable by commands; wrapped in a generation (name, kind `story`, model, recipe), it passes the contract’s validator, which the builder checks.',
        actions: '`invoke` applies one command at the current clock (R7.6), or at `at` after running until that instant: `command`, `operation` (its label), `from` (the key of the card it is invoked from), `arguments`. With `answers`, the step’s prompt stubs act (R11.1), answered by the texts the case records in place of a model: by stub name, one text for every call of the stub, or a list read in the order the stub is asked, an answer asked again included; without `answers` the run has no model. `next`, `runUntilQuiet`, `runUntil` (an instant), `runUntilNothingDue` (R7.6). `inject` raises an external event: `event`, `context`, `payload`, `at` to schedule it. `edit` is a patch: `op`, `target` (a key), `path`, `value`. `evaluate` a safe operation, with the value it must return in `expect.returns`. `checks` evaluates the rules on the state; `report` the executability report; `replay` the given log; `checkProbes` the given log’s probes (R2.16); `runLeftUndone` runs, by the reader’s choice, the item at `index` among those the generator left undone (R1.6, R7.6); `generate` replaces the given state with the generator’s history of the model under an inline `scenario` and a `seed` (§13.3), its steps counted as given; `reexecute` runs an exact log again from the instances before step 1 and compares it with what it holds (R12.9); `exportTests` exports the exact steps of the log as acceptance tests (R12.10), one test per step, the range `from` to `to` when given; `runTests` runs acceptance tests on the interpreter (R12.10), those exported or `tests`, the case’s own, which the runner wraps in a document of the case’s model; `replay` applies the log as it stands, the given steps and those the actions appended, and reports what differs (R12.8); `undo`; `cursor` moves the cursor to a step, so that the next action forks (R12.4); `expect` asserts, between actions, what `then` asserts at the end, its `steps` listing the steps appended so far. `list` asks what a card or a class lists (R2.17): `on` is a key, or `{ entity, context }` for a class; `expect` is the listing, exact and in order, each entry checked on what it gives: `operation`, `owner`, `command` (null for an evaluation), `on` (`instance` or `new`), `from` (the card’s instance when the operation acts on it, else null), `arguments` (what the card fills), `missing` (the required fields neither the card nor the model fills, in declaration order), `generated` (the fields the model fills with a drawn identity, R2.20), `outcome` of trying it (`accepted`, `rejected`, `not-executable`, `undecided` when its target is a field the reader still has to give), `rejection`, `undecided`, `class` and `codes` (the report’s), `handlers` (for a command with several, OPS-N02, named as the report names operations), `issuedBy`, `value` (an evaluation’s). `try` tries a command as `invoke` would give it (R2.18), with in `expect` what it must return: `step`, checked as a step of `then.steps`; `agenda`, the items its commit would add, exact; `offers`; the runner checks that the generation is the same before and after.',
        keys: 'An instance is named by its key, `Entity:id`, or `Context.Entity:id` when two contexts declare the entity. An entity in a payload is written as a reference.',
        variables: 'A value written `?name` is drawn by the interpreter (an identity, a correlation identifier): it is bound where it first appears, the actions and each `expect` being read in order and `then` last, and must be equal wherever it appears again. An action uses only variables an earlier `expect` has bound.',
        steps: '`then.steps` lists every step the actions appended, in order, and no other. Each expected step lists what it checks; a property it leaves out is not checked, and a property written `null` must be absent or null. `transitions` matches the step’s `transition` or `transitions`. These lists, when given, are exact and in order: `transitions`, `created`, `events`, `calls`; `defects` and `alerts` are exact, in any order; `changes` is a set, and the step may hold changes it does not list; an event’s `payload` lists the fields it checks. `causedBy.event` matches the event’s name or its identifier (R6.3). `reads` is the step’s read set (R12.10), exact, in any order: keys, and `{ all: Entity }` for a class read whole. `rejection.reason` is exact; `rejection.unknown: false` matches a rejection not marked unknown, the property absent or false; `rejection.reasonMentions` lists words the interpreter’s own reason must contain. `offers` are the operations a refusal offers (R2.15), each with its `actions` (R2.19): an output of the interpreter, not of the log. An `about` written as a key matches a reference.',
        state: '`then.state` lists assertions on the state after the actions: an instance’s slots (a subset; `view: true` for a read-only entity synced by query, which the generation does not hold), `count` of an entity’s instances. Decimals compare as R3.4 says, except with `exact: true`.',
        agenda: '`then.leftUndone` lists the items a generator left undone (R1.6), listed apart and not due, exact, each with what `then.agenda` checks and `warning`, the code of the warning that announces it. `then.agenda` lists every item still due, in execution order (R6.8), with what it checks: `kind`, `command` or `event` or `projection`, `arguments`, `about`, `due`, `causedBy`, and `context`, the bounded context the item runs in (for a delivery, the consuming one), in a model with several (R1.6).',
        checks: '`then.checks` lists checks that must be present, as a subset, every rule of the model being evaluated on the state after the actions; `absentChecks` checks that must not be; `undecided` the rules reported as not decided, with their instance count; `notUndecided` rules that must not be reported as not decided. A check’s `source.name` matches as the contract says: a name and a longer one that ends with it after a dot name the same rule [GEN Check].',
        stubs: '`then.stubs` lists entries that the generation’s `stubs` must hold, as a subset (R11.7). `then.absentReport` lists elements the executability report must not hold.',
        report: '`then.report` lists elements of the executability report: operations as `Owner."Label"` or `Owner.name`, and in every element a name two contexts declare prefixed by its context, `reaction R`, `event E`, `error event E`, `projection E`, `invariant Owner.name`, `machine Owner.Machine`; for each, its class when it has one (`executable`, `with a stub`, `not executable`) and its codes, exactly, as a set (a code an element carries twice counts once); `missing`, the codes for which the entry says what is missing for a plausible default (R11.6). A stub file the report speaks of is the element `stub file ‹path›`. `reportComplete` names the kinds of element whose list is complete.',
        messages: '`then.messages` lists the run messages (OPS-R01 to OPS-R04); `then.error` a refusal of the action itself, with no step. `then.distinct` lists groups of variables whose values must differ from each other; `then.fork.notKnown` checks the slots a fork names as not held exactly as of its step (R12.7): `includes` must be among them, `excludes` must not; `then.logIncludes` lists step patterns, each of which some step of the whole log, given or appended, must match; `then.logOrder` lists pairs of patterns: every step matching `after` must have a step matching `before` earlier in the log, with the same `causedBy` when `sameCause` and the same instant when `sameInstant`, and some step must match `after`.',
        acceptance: '`then.acceptance` checks the exported document (R12.10): `stubs`, exact, in any order; `tests`, exact and in order, each with its `given` (`at`, `complete`, `run`, as written; `instances`, the keys of its individuals, exact; `state`, their slots, as `then.state` reads them; `answers`, a subset) and its `steps`, each with its `step`, its `when` as written, and its `then`, whose lists `transitions`, `created`, `removed`, `changes`, `events`, `calls`, `defects` and `alerts` are matched closed and in any order, and `causes` in order. `given.notKnown`, written `{ includes, excludes }`, is checked as `then.fork.notKnown` is. `then.acceptance: null` says no document was written, and `then.exportProblems` lists problems the exporter must report, as a subset, each with what it checks (`severity`, `step`). A property written `null` must be absent. A placeholder is written as the format writes it: `{ "$bind": "?name" }` binds the name the exporter chose, and `{ "$now": … }` and `{ "$today": … }` compare by the length of their offset. `then.testResults` lists one result per test run, in order: `passed`, and for a failure the `step` and the `member` of the then that differs.',
        applies: 'A case marked `applies.until` holds until the change of Appendix A it names is built; one marked `applies.after` holds from then on, and its model may not parse before. An expectation marked `until` likewise.',
        determinism: 'Every case is run twice from its given state; the two logs must be equal as canonical JSON (R1.9).',
    },
    models,
    fixtures,
    cases,
    coverage: { cases: cases.length, bySection: coverage.bySection, rules: coverage.rules, codes: coverage.codes, ordersOperations: coverage.operations },
};

writeFileSync(join(here, 'operation-semantics.conformance.json'), `${JSON.stringify(suite, null, 2)}\n`);
console.log(`${cases.length} cases written to operation-semantics.conformance.json`);
console.log('by section:', JSON.stringify(coverage.bySection));
if (problems.length) {
    console.error(`${problems.length} problem(s):\n- ${problems.join('\n- ')}`);
    process.exit(1);
}
console.log(`every rule of §2 to §8 (${rules.length}), every code of §10 (${codes.length}) and every orders operation (${ordersOperations.length}, ${handled.length} of them on a command, each expected accepted) is covered; ${parse ? 'every model parses' : 'models not parsed (--no-parse)'}; ${validated ? 'every given state is a valid generation' : 'given states not validated (no metamodels build)'}`);

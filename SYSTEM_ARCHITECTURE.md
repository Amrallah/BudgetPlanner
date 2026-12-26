# Finance Dashboard - System Architecture Document

**Version:** 2.2 - Consolidated Documentation Set  
**Date:** July 10, 2026  
**Status:** Canonical architecture reference. This is the single source of truth for system architecture; all other historical architecture/analysis MD files have been retired and folded into this document.  
**Architecture:** Hook-Based Distributed State (13 Custom Hooks, No Redux/Zustand)

> This repository intentionally keeps exactly three living specification documents: [SYSTEM_ARCHITECTURE.md](SYSTEM_ARCHITECTURE.md) (this file), [FUNCTIONAL_REQUIREMENTS.md](FUNCTIONAL_REQUIREMENTS.md), and [TEST_SCENARIOS.md](TEST_SCENARIOS.md). Update this file whenever architecture changes instead of creating new analysis/checkpoint files.

**Recent Updates (Jul 11, 2026 - Light/dark theme toggle + contrast rework):**
- ✅ App now supports BOTH light and dark themes with a persistent user toggle (sun/moon
  button in the header and on the login screen), instead of dark-only. Choice is saved to
  `localStorage['fd-theme']` (`lib/hooks/useTheme.ts`, `components/ThemeToggle.tsx`) and
  restored on every visit; falls back to OS `prefers-color-scheme` when nothing is stored, then
  defaults to dark. A blocking inline script in `app/layout.tsx`'s `<head>` applies the theme
  class before first paint to avoid a flash of the wrong theme.
- ✅ Reworked all semantic accent colors (category cards, alert/warning banners, badges) to use
  paired `text-COLOR-700 dark:text-COLOR-400` / `bg-COLOR-50 dark:bg-COLOR-500/10` style classes
  so contrast is correct in both themes, replacing several dark-only shades that were unreadable
  once real light mode returned.
- ✅ Refined the light-mode CSS palette (`app/globals.css` `:root`) to match the same
  indigo/blue accent hue as dark mode instead of the plain grayscale shadcn default.

**Recent Updates (Jul 11, 2026 - Dark professional theme redesign):**
- ✅ App now runs in dark mode by default (`<html className="dark">`), with a navy/charcoal
  background + single indigo/blue `--primary` accent defined in `app/globals.css` (shadcn/ui
  CSS-variable token system).
- ✅ Migrated ad-hoc hardcoded Tailwind colors (bg-white, gray-*, slate-*, blue-* utility
  classes) app-wide to theme tokens (`bg-card`, `bg-muted`, `text-foreground`,
  `text-muted-foreground`, `border-border`, `bg-primary`/`text-primary`) so all
  sections/modals share one consistent, theme-aware palette; semantic alert colors
  (red/green/amber) tuned to translucent dark-safe variants.
- ✅ Pure visual change - no functional/behavioral logic touched; full test suite (789/789)
  and `npm run build` verified after the change.

**Recent Updates (Jan 4, 2026 - Session Commit c25c40b):**
- ✅ Added responsive 2-column grid layout (Monthly+Variable left, Fixed 480px right)
- ✅ Updated Component Architecture section with visual layout diagram
- ✅ Documented responsive grid container structure and breakpoints
- ✅ Updated Fixed Expenses styling documentation (slate palette, compact spacing)
- ✅ Modernized layout for all screen sizes (mobile stack, desktop 2-column)

**Recent Updates (Jan 23, 2026 - Manual rollover & savings validation):**
- ✅ Added manual salary month rollover flow with carry-to-budgets vs carry-to-savings options (locks month, adds rolloverIncome to next month)
- ✅ Validation and balance checks include saveBonus/saveExtra in totals; persistence normalized to keep bonuses at 0
- ✅ Expanded regression suite (701 tests) covering manual rollover, saveBonus/saveExtra, and modal validation edge cases

**Changelog (Post-9ad087f commits):**
- **c25c40b** (Jan 4, 2026): Optimize dashboard layout and modernize Fixed Expenses styling
  - Responsive grid: left column (flex-1) for Monthly+Variable, right column (480px) for Fixed
  - Updated color palette: slate-50 bg, slate-200 borders, amber-500 accent bars
  - Compact spacing: space-y-2.5 sm:space-y-3 throughout
  - Simplified Fixed Expenses UI: icon-only payment toggles, centralized help text
  - Input heights: h-9 standard, h-8 compact, matching buttons for cohesion
  
- **be9cf03**: Implement explicit overspend compensation flow
  - Added overspending detection and savings cascade logic
  - User feedback for critical overspend situations
  
- **2317cf7**: Add compensation flow for overspend
  - Compensation workflow for handling negative savings
  
- **be74b65**: Reposition utility cards row to after fixed expenses board
  - Layout optimization for utility cards section
  
- **9881f45**: Add new utility cards row with Withdraw from Savings and Entertainment from Savings
  - New calculator cards for savings analysis
  
- **9f24f8d**: Restore card background colors in analytics section
  - Fixed analytics section styling
  
- **0f149d8**: Stabilize force rebalance run
  - Improved force rebalance modal stability
  
- **22cf6b6**: Ensure Fix All uses latest selected option
  - Force rebalance "Fix All" button refinement
  
- **9755f50**: Implement option tracking for Force Rebalance Modal 'Fix All' button
  - Track user's selected fix option across multiple issues

---

## CRITICAL CORRECTIONS FROM FULL CODEBASE ANALYSIS

### Major Architectural Discoveries (Not in v1.0)

1. **Corrected Decision 6:** Changed from "Debounced Auto-Save" to **"Explicit Manual Save Button (No Auto-Save)"**
   - User must click Save button to persist changes
   - Button disabled when budget issues exist
   - No background/periodic saves
   - Single save operation = atomic Firestore write

2. **Hook-Based Architecture (13 Hooks):**
   - NOT centralized Redux/Zustand
   - Distributed state across custom hooks
   - Hook composition pattern
   - Core hooks → Feature hooks → Modal hooks

3. **Pending Changes Subsystem:**
   - Tracks deferred budget-related operations
   - Requires explicit "Confirm" before applying
   - Enables complex multi-step workflows

4. **Force Rebalance Quick-Fix System:**
   - 4 distinct quick-fix algorithms (Adjust Savings/Groc/Ent, Equal Split)
   - Immediate Firestore persistence
   - Recovery mechanism for invalid budget states

5. **Undo Snapshot Architecture:**
   - Captures before/after state for all major changes
   - Type-specific revert logic
   - Single-level undo (only last change)
   - Stored in component state (no persistence)

6. **Strict Budget Balance Validation:**
   - MUST equal exactly: `save + groc + ent === available`
   - No flexibility beyond floating-point rounding tolerance (within 0.5 SEK, see `lib/budgetBalance.ts`)
   - Hard constraint blocking saves
   - Enforced in calculations AND validation layer

---

## Table of Contents

1. [Architecture Overview](#architecture-overview)
2. [Technology Stack](#technology-stack)
3. [Core Decisions (Revised)](#core-decisions-revised)
4. [Data Flow Architecture](#data-flow-architecture)
5. [State Management (13 Hooks)](#state-management-13-hooks)
6. [Calculation Engine](#calculation-engine)
7. [Validation & Safety](#validation--safety)
8. [Persistence Layer](#persistence-layer)
9. [Error Handling & Recovery](#error-handling--recovery)
10. [Performance Optimizations](#performance-optimizations)

---

## Architecture Overview

### High-Level System Diagram
```
┌─────────────────────────────────────────────────────┐
│           USER INTERFACE (React Components)         │
│                  app/page.tsx (3,029 lines)         │
│  ┌─────────────────────────────────────────────┐   │
│  │ 30+ useState Hooks (UI state, modals, forms)│   │
│  │ 13+ Custom Hook Integrations (data/logic)   │   │
│  │ Memoized Calculations (useMemo)             │   │
│  │ Component Memoization (React.memo)          │   │
│  └─────────────────────────────────────────────┘   │
└────────────────┬────────────────────────────────────┘
                 │ Data / Actions
                 ▼
┌─────────────────────────────────────────────────────┐
│        STATE MANAGEMENT LAYER (13 Custom Hooks)     │
│  ┌──────────────────────────────────────────────┐   │
│  │ Core Hooks (3):                              │   │
│  │ • useFinancialState (271 lines)              │   │
│  │ • useMonthSelection                          │   │
│  │ • useTransactions                            │   │
│  ├──────────────────────────────────────────────┤   │
│  │ Feature Hooks (2):                           │   │
│  │ • useFixedExpenses                           │   │
│  │ • useVariableExpenses                        │   │
│  ├──────────────────────────────────────────────┤   │
│  │ Validation Hooks (1):                        │   │
│  │ • useBudgetValidation                        │   │
│  ├──────────────────────────────────────────────┤   │
│  │ Modal Hooks (7):                             │   │
│  │ • useModalState                              │   │
│  │ • useBudgetRebalanceModal                    │   │
│  │ • useForceRebalanceModal                     │   │
│  │ • useSalarySplitModal                        │   │
│  │ • useExtraSplitModal                         │   │
│  │ • useNewExpenseSplitModal                    │   │
│  │ • Additional modal hooks                     │   │
│  └──────────────────────────────────────────────┘   │
└────────────────┬────────────────────────────────────┘
                 │ State Updates / Load/Save
                 ▼
┌─────────────────────────────────────────────────────┐
│         DATA ACCESS LAYER (Firestore Integration)   │
│  ├─ lib/finance.ts (getFinancialData)              │
│  │  └─ Calls lib/validators.ts (validateFinancialDoc) │
│  └─ lib/finance.ts (saveFinancialData)             │
│     └─ Writes to Firestore with serverTimestamp   │
└────────────────┬────────────────────────────────────┘
                 │ Firestore Operations
                 ▼
┌─────────────────────────────────────────────────────┐
│       CALCULATION LAYER (lib/calc.ts)               │
│  • calculateMonthly(data, fixed, varExp): Process  │
│    all 60 months with complex business logic       │
│  • Overspending detection & cascading              │
│  • Critical overspend flagging                     │
│  • Balance calculation                             │
│  • Rollover eligibility detection                  │
└─────────────────────────────────────────────────────┘
```

### Component Architecture (Physical Structure)

**File Organization:**
```
app/
├── page.tsx (3,029 lines - MAIN)
│   ├── Imports 13+ hooks
│   ├── 30+ useState for UI state
│   ├── Calculation memoization
│   └── 100+ Event handlers
│
components/
├── Auth.tsx (Authentication UI)
├── AuthProvider.tsx (Auth context)
└── ui/
    ├── button.tsx
    └── card.tsx

lib/
├── hooks/ (8+ custom hook implementations)
├── calc.ts (60-month calculation engine)
├── finance.ts (Firestore data access)
├── firestore.ts (User creation on login)
├── validators.ts (Runtime validation)
├── types.ts (TypeScript definitions)
├── utils.ts (UI helpers)
└── firebase.ts (Firebase init)
```

**Visual Layout (Responsive Grid, updated 2026-07-11 Budgets/Income IA rework, rounds 1-5):**
```
┌─────────────────────────────────────────────────────────────┐
│ Header: Month Nav | Pending Changes | Save Timestamp | Save │
├─────────────────────────────────────────────────────────────┤
│                                                               │
│  Left Column (lg: flex-1):      Right Column (lg: 480px):   │
│  ├─ Income & Salary card        ├─ FixedExpenses Card      │
│  │  (IncomeSection - compact,   │  ├─ Expense List         │
│  │   read-only stats, NOT       │  │  ├─ Name/Amount       │
│  │   MonthlySection anymore)    │  │  ├─ Payment Toggle    │
│  │  ├─ Income + "Change" button │  │  └─ Edit/Delete       │
│  │  └─ Extra Income + "+ Add"   │  │                        │
│  │     button (inline popovers) │  │                        │
│  │                              │  └─ Add Expense Form     │
│  ├─ Budgets card (BudgetSection)│                          │
│  │  layout: columns | tabs      │                          │
│  │  (user-toggled, persisted)   │                          │
│  │  ├─ Groceries bucket         │                          │
│  │  ├─ Entertainment bucket     │                          │
│  │  └─ Savings bucket           │                          │
│  │     ├─ Total Savings         │                          │
│  │     └─ Previous (carried     │                          │
│  │        over, compact line)   │                          │
│  │                              │                          │
│  ├─ "Tools & Insights"          │                          │
│  │  (UtilityCardsRow - moved    │                          │
│  │   INTO this column below     │                          │
│  │   Budgets to fill the space  │                          │
│  │   that used to sit empty     │                          │
│  │   next to a long Fixed       │                          │
│  │   Expenses list): Withdraw,  │                          │
│  │   Emergency Buffer, Ent %    │                          │
│  │   calculator, What-if - all  │                          │
│  │   stacked vertically         │                          │
│                                                               │
│  Below both columns (full width): AdditionalFeaturesSection  │
│  (overspend warning + rollover confirm UI) only - Tools &     │
│  Insights is NOT here anymore, see left column above.        │
│                                                               │
│  Responsive Behavior:                                       │
│  • Mobile: Full-width stack (flex-col)                     │
│  • lg (1024px+): 2-column grid (flex-row), lg:items-start   │
│    so a long Fixed Expenses list does NOT stretch the       │
│    shorter left column's cards taller than their content    │
│  • Left grows to available space (flex-1)                  │
│  • Right fixed at 480px (w-[480px])                        │
│  • Gap between sections: 16-20px (gap-4 lg:gap-5)          │
│                                                               │
└─────────────────────────────────────────────────────────────┘
```

**Container Structure (app/page.tsx):**
```typescript
// Main responsive grid container - lg:items-start prevents the shorter left column from
// being stretched to match a long Fixed Expenses list's height
<div className="flex flex-col lg:flex-row lg:items-start gap-4 lg:gap-5">
  
  // Left column: Income & Salary + Budgets + Tools & Insights (all stacked)
  <div className="w-full lg:flex-1 flex flex-col gap-4 lg:gap-5">
    <IncomeSection />          {/* Income + Extra Income, read-only stats + popover buttons */}
    <BudgetSection />          {/* Groceries, Entertainment, Savings - one consolidated card */}
    <UtilityCardsRow />        {/* "Tools & Insights": Withdraw, Emergency Buffer, Ent %, What-if */}
  </div>
  
  // Right column: Fixed Expenses (fixed width, predictable position always)
  <div className="w-full lg:w-[480px]">
    <FixedExpensesCard />      {/* Fixed expenses list & add form */}
  </div>
  
</div>
```

**Component Responsibilities:**
- **IncomeSection:** Read-only Income/Extra Income display; "Change"/"+ Add" buttons open inline popovers that feed the existing salary-changed / split-extra-income flows
- **BudgetSection:** Manage grocery/entertainment/savings budgets and transaction tracking, in one card with a columns/tabs layout toggle
- **UtilityCardsRow ("Tools & Insights"):** Withdraw from Savings, Emergency Buffer, Entertainment-%-of-savings calculator, What-if Calculator - stacked vertically in the left column
- **FixedExpensesCard:** Display and manage monthly recurring expenses with payment status tracking

---

## Technology Stack

### Framework & Runtime
- **Framework:** Next.js 16.1.1 (app router, SSR-ready)
- **Runtime:** React 19.2.3 (hooks-based)
- **Language:** TypeScript 5.x (100% type coverage, zero `any` types)

### UI & Styling
- **CSS:** Tailwind CSS 4.x, dark-mode-first theme (shadcn/ui "new-york" style, CSS-variable
  tokens in `app/globals.css` - navy/charcoal background, indigo/blue `--primary` accent)
- **Components:** Radix UI (accessible primitives), shadcn/ui `components/ui/*` (Button, Card)
- **Icons:** Lucide React

### Backend & Data
- **Backend:** Firebase 12.7.0
  - Authentication (email/password, OAuth)
  - Firestore document database
- **Database Structure:** `users/{uid}/financial/data`

### Testing & Quality
- **Test Framework:** Vitest 4.0.16
- **Test Status:** 701 passing tests (100% pass rate)
- **Linting:** ESLint + eslint-config-next (0 errors)
- **Type Safety:** 100% TypeScript coverage

### Build & Deploy
- **Build Tool:** Next.js build system (webpack)
- **Development:** `next dev` for local development
- **Production:** `npm run build` + `npm run start`

---

## Core Decisions (Revised)

### Decision 1: Hook-Based State Management (Over Redux/Zustand)
**Rationale:**
- Simpler for single-user application
- Better code colocation (hooks near usage)
- Reduced boilerplate compared to Redux
- Easier testing with component state

**Implementation:**
- 13 custom hooks providing distributed state
- Hook composition (core → feature → modal)
- No centralized action dispatch
- Direct state updates via setters

**Trade-offs:**
- Prop drilling mitigated by hook composition
- State sharing explicit (vs implicit redux store)
- Easier for small-to-medium apps
- Scales to 100+ components without refactoring

### Decision 2: Explicit Manual Save Button (NOT Auto-Save)
**Rationale:**
- User has explicit control over when changes persist
- Complex workflows (splits, allocations) require multi-step confirmation
- Validation gate (must fix budget issues before save)
- Prevents accidental data corruption

**Implementation:**
- Save button in header, always visible
- Button disabled when `budgetBalanceIssues.length > 0`
- Button disabled when `hasChanges === false` (no changes to save)
- Single click = atomic Firestore operation

**Workflow:**
1. User makes changes (fields become `hasChanges = true`)
2. User clicks Save button
3. System validates all 60 months
4. If validation fails → Force Rebalance modal
5. If validation passes → Firestore write
6. Success → "Saved" badge with timestamp
7. `hasChanges = false`

### Decision 3: Strict Budget Balance Validation
**Rationale:**
- Prevents invalid financial states
- Hard constraint ensures data integrity
- Clear user feedback on what needs fixing
- Force Rebalance provides automated recovery

**Rule:**
```
For each month i:
  savings + groceries + entertainment === available balance (within 0.5 SEK tolerance)

Where:
  available = income + extraInc - fixedExpenses
  groceries = baseBudget + bonus + extra
  entertainment = baseBudget + bonus + extra
  savings = baseBudget + extra
```

**Enforcement:**
- Validation runs before EVERY save
- Blocks save if any month invalid
- Shows exact deficit amounts
- Force Rebalance offers 4 quick-fix options

### Decision 4: Snapshot-Based Undo (Single Level)
**Rationale:**
- Simple to implement and reason about
- Covers most common use case (undo last change)
- Reduces memory overhead
- No need for Redux devtools or time-travel debugging

**Implementation:**
- Captures before/after state before major operations
- Stores in component state (not persisted)
- Type-specific revert logic:
  - Salary change: Restores data[i].inc + budget allocation
  - Budget change: Restores varExp budgets + bonuses
  - Extra income: Restores data[i].grocExtra/entExtra/saveExtra
  - Fixed expense: Restores fixed array + associated budgets
- Single "Undo Last Change" button
- No multi-level undo stack

### Decision 5: Pending Changes Tracking System
**Rationale:**
- Complex operations (fixed expense edits) can't apply immediately
- Requires user confirmation of split allocation
- Enables deferred application of changes
- Prevents half-complete operations

**Implementation:**
- `pendingChanges: Change[]` array in state
- Captures what's changing, when, and scope
- Simulation validates entire change set
- User clicks "Confirm" to add to pending
- Manual Save applies all pending changes atomically

### Decision 6: Calculation Engine Memoization
**Rationale:**
- 60-month calculation is expensive (1000s of operations)
- Memoization prevents recalculation on every render
- Only recalculates when inputs change
- Dramatic performance improvement (30-50% re-render reduction)

**Implementation:**
```typescript
const calculation = useMemo(() => {
  return calculateMonthly(data, fixed, varExp, autoRollover);
}, [data, fixed, varExp, autoRollover]);
```

---

## Data Flow Architecture

### Flow 1: Application Initialization
```
1. User loads app
2. AuthProvider checks onAuthStateChanged
3. If logged in:
   a. useFinancialState calls getFinancialData(uid)
   b. getFinancialData fetches from Firestore
   c. Calls validateFinancialDoc (runtime validation)
   d. Returns validated data object
   e. Populates state (data, fixed, varExp, transactions)
4. Dashboard renders with loaded data
5. calculateMonthly runs (memoized)
6. All sections render with calculations
```

### Flow 2: User Makes Income Change
```
1. User edits income field
2. onBlur triggers handleMonthlyChange
3. System detects change (newValue !== oldValue)
4. Sets hasChanges = true
5. Opens useSalarySplitModal
6. User allocates delta to save/groc/ent
7. Validation checks budget balance
8. If valid:
   a. Creates undo snapshot
   b. Updates data[i].inc + bonus allocations
   c. Keeps modal open until user clicks Apply
   d. Sets hasChanges = true
9. If invalid: Shows error, blocks apply
10. Modal closes, user can Save later
```

### Flow 3: User Makes Budget Change
```
1. User edits grocery/entertainment budget
2. onBlur triggers handleBudgetChange
3. Calculates change amount
4. Opens useBudgetRebalanceModal
5. User allocates change to other budgets
6. Validation checks budget balance
7. If valid:
   a. Creates undo snapshot
   b. Updates varExp.grocBudg[i] or varExp.entBudg[i]
   c. Updates other category bonuses
   d. Modal closes
8. Sets hasChanges = true
9. User can Save later
```

### Flow 4: User Adds Extra Income
```
1. User enters extraInc amount > 0
2. useExtraSplitModal opens
3. User allocates across save/groc/ent
4. Total must equal extraInc exactly
5. If valid:
   a. Adds to: data[i].grocExtra, entExtra, saveExtra
   b. Merges: data[i].inc += extraInc
   c. Clears: data[i].extraInc = 0
   d. Records transaction
   e. Creates undo snapshot
6. Modal closes, sets hasChanges = true
7. User can Save later
```

### Flow 5: Manual Salary Month Rollover (new manual advance)
```
1. User clicks "Start new salary month" on the current salary month or the next unlocked month after early advance
2. Preconditions: not on last month, current month not already processed/locked
3. If both full budgets are exactly spent, show confirmation without choices. Otherwise, show:
  - Carry leftovers to next month budgets (groceries/ent stay in category)
  - Move all leftovers to savings (next month)
4. On confirm:
  a. Compute signed leftovers from each full budget (base + bonus + extra) minus its spending
  b. Mark current month locked: rolloverProcessed = true, monthLocked = true, entBudgLocked = true
  c. Add leftovers to next month rolloverIncome to raise available balance
  d. Allocate leftovers based on choice:
    - carryToBudgets → next grocExtra/entExtra
    - carryToSavings → next rolloverIncome, reflected in calculated savings
  e. Reset next month spent tracking to 0 (fresh start)
5. Advance selection to next month, set hasChanges = true
6. Persist immediately via saveData (best effort; shows error toast if blocked)
```

### Flow 6: User Tries to Save with Budget Issues
```
1. User clicks Save button
2. System runs recomputeBudgetIssues()
3. For each month, validates: save + groc + ent === available
4. Collects all invalid months
5. If issues found:
   a. Opens useForceRebalanceModal
   b. Shows first issue with deficit amount
   c. Offers 4 quick-fix options
   d. User selects option OR enters manual values
   e. User clicks "Apply This Month" or "Fix All"
   f. Updates month budgets
   g. Re-validates
   h. If valid: Closes modal, clears issues
6. Continues to next issue if multiple
7. All issues resolved:
   a. Calls saveFinancialData(uid, {data, fixed, varExp, ...})
   b. Firestore writes document
   c. Sets hasChanges = false
   d. Shows "Saved" badge
8. If Firestore error: Shows error, hasChanges remains true
```

### Flow 7: User Edits Fixed Expense
```
1. User clicks expense amount (edit mode)
2. Opens useFixedExpenseEditModal
3. User enters new amount and scope:
   - "This month only"
   - "This and future months"
   - "Delete completely"
4. System calculates change
5. Opens split allocation modal (if needed)
6. User allocates change across budgets
7. If scope is single month: Updates immediately
8. If scope is multi-month:
   a. Adds to pendingChanges array
   b. Shows "X pending changes" badge
9. User clicks "Confirm" in main view:
   a. Applies all pending changes
   b. Updates fixed array
   c. Updates varExp bonus allocations
10. Sets hasChanges = true
11. User clicks Save to persist
```

### Flow 8: User Performs Undo
```
1. User clicks "Undo Last Change" button
2. System checks if undo snapshot exists
3. If snapshot available:
   a. Shows confirmation modal: "Undo changes to [field]?"
   b. User clicks "Confirm Undo"
   c. Restores before-state to current state
   d. Clears undo snapshot
   e. Sets hasChanges = true
4. User can now Save to persist undo
```

### Flow 9: Manual Save to Firestore
```
1. Precondition: hasChanges = true AND no budget issues
2. User clicks Save button
3. System constructs payload:
   {
     data: DataItem[],          // 60 months
     fixed: FixedExpense[],     // All expenses
     varExp: VarExp,            // Budgets & spent
     transactions: Transactions,// History
     autoRollover: boolean,     // Setting
     updatedAt: serverTimestamp() // Firestore timestamp
   }
4. Calls saveFinancialData(uid, payload)
5. Firestore writes atomically
6. On success:
   a. Sets hasChanges = false
   b. Updates lastSaved timestamp
   c. Shows "Saved" badge
   d. Clears any error states
7. On failure (network):
   a. Shows error message
   b. hasChanges remains true
   c. Save button remains enabled
```

### Flow 10: Transaction Overspend Compensation (NEW)
```
1. User adds/edits transaction with amount A
2. System calculates: remainingBudget = budgetTotal - currentSpent
3. If A > remainingBudget:
   a. overspendAmount = A - remainingBudget
   b. Identify available compensation sources:
      - Other budget category (groc ↔ ent switch): Check remaining balance
      - Planned savings: Check data[month].save
      - Previous month savings: Check data[month].prev
   c. Filter sources where available >= overspendAmount
   d. If no sources available: Alert and reject transaction
   e. Else: Show CompensationModal with available sources
4. User selects ONE source from modal
5. Apply compensation based on source:
   
   If source === 'other-category':
     varExp.sourceBudg[month] -= overspendAmount
     varExp.targetBudg[month] += overspendAmount
   
   If source === 'savings':
     data[month].save -= overspendAmount
     varExp.targetBudg[month] += overspendAmount
   
   If source === 'previous':
     data[month].prev -= overspendAmount
     data[month].prevManual = true
     varExp.targetSpent[month] -= overspendAmount  // No budget inflation
6. Record transaction with compensation metadata:
   { amt: A, ts: now, compensation: { source, amount: overspendAmount } }
7. Update spent: varExp.targetSpent[month] += A
8. Close modal, set hasChanges = true
9. On error: Show message, don't add transaction

Reversal (on Edit/Delete):
- Reverse compensation transforms FIRST
- Restore budgets or previous savings
- Then proceed with delete OR revalidate edit with new amount
```

---

## State Management (13 Hooks)

### Core Hooks (3 Total)

#### Hook 1: useFinancialState
**Purpose:** Main data state and Firestore integration  
**Location:** lib/hooks/useFinancialState.ts (271 lines)  
**State Variables:**
- `data: DataItem[]` - 60-month income/savings/extras
- `fixed: FixedExpense[]` - Bills and subscriptions
- `varExp: VarExp` - Grocery/entertainment budgets and spent
- `transactions: Transactions` - Transaction history
- `autoRollover: boolean` - Rollover setting
- `salaryDay: number` - Day of month (1-31) the user is paid, default 25
- `planStartDate: Date` - Anchor date for the 60-month plan; fixed once a document exists (persisted `startDate`, or the legacy Dec 25 2025 constant), otherwise computed live from `salaryDay`
- `loading: boolean` - Firestore load state
- `error: string | null` - Load errors
- `lastSaved: string | null` - Last save timestamp

**Key Functions:**
- `loadData(uid)`: Fetches from Firestore, validates, populates state
- `saveData(payload)`: Writes to Firestore with validation
- `updateData(month, updates)`: Batches month updates
- `updateFixed(expenses)`: Updates fixed expenses
- `updateVarExp(updates)`: Updates variable budgets
- `resetPlanAnchor()`: Clears the fixed plan anchor and resets `salaryDay` to the default, so `planStartDate` goes back to being computed live. Called when the user deletes all their data and re-runs Setup, so picking a new payday actually re-anchors the plan instead of the old persisted `startDate` silently overriding it.

**Dependencies:**
- Firebase `doc()`, `getDoc()`, `setDoc()`, `serverTimestamp()`
- `validateFinancialDoc()` for runtime validation
- `calculateMonthly()` for derived state

#### Hook 2: useMonthSelection
**Purpose:** Current month navigation state
**State Variables:**
- `sel: number` - Currently selected month index (0-59). Defaults to the index of the most recently-active "salary month" - the last month whose date (including its salary-day component) is `<= now` - not always 0 and not simple calendar-month matching. E.g. if the plan's salary day is the 25th and today is July 10, the active index is still June, since the 25th hasn't occurred yet in July.
- `currentIndex: number` - The active salary month's index, computed independently of `sel`/user navigation. Used to render past/current/future status (e.g. the month dropdown's ✅/🟢/🔴 icons) so it stays correct even if the user has manually selected a different month.
- `months: MonthItem[]` - Month labels/dates, generated from a `startDate` anchor (default: legacy Dec 25 2025 constant `DEFAULT_START_DATE`, overridden by the caller with the user's persisted `planStartDate` once loaded from Firestore — see `useFinancialState`). Each month preserves the same day-of-month as the anchor (clamped for short months like February) for `date`/`day`, but `name` is labeled after the calendar month containing the TRUE majority of the cycle's days by actual day-count (see `getCycleLabelDate`), e.g. a payday on the 25th labels the June25–July24 cycle "Jul 2026" (24 July days vs 6 June days), and a payday on the 5th labels the July5–Aug4 cycle "Jul 2026" (27 July days vs 4 August days) — not simply "whichever month the cycle's last day falls in", which is wrong for early paydays.

**Key Functions:**
- `goToMonth(n)` / `setSel(n)`: Sets current month (clamped)
- `goNext()`: Increments month
- `goPrev()`: Decrements month
- `isPassed(n)`, `getRolloverDays(n)`
- `resolveSalaryAnchorDate(now, salaryDay)`: exported helper - given "today" and a salary day-of-month, returns the most recent salary date `<= now` (rolling back to the previous month if this month's payday hasn't happened yet). Used by `useFinancialState` to anchor brand-new users' plans.

**Dependencies:**
- `useFinancialState` (supplies `planStartDate` and `salaryDay`, the per-user plan anchor and payday, via `app/page.tsx`)

#### Hook 3: useTransactions
**Purpose:** Transaction CRUD operations  
**State Variables:**
- `selectedCategory: "groc" | "ent"` - Which category to edit
- `editingMonth: number | null` - Which month being edited
- `transactionErrors: Map<string, string>` - Validation errors

**Key Functions:**
- `addTransaction(month, category, amount)`: Adds transaction
- `updateTransaction(month, category, txIndex, newAmount)`: Edits transaction
- `deleteTransaction(month, category, txIndex)`: Removes transaction
- `getTransactions(month, category)`: Retrieves transactions

**Dependencies:**
- useFinancialState (reads/writes transactions)

---

### Feature Hooks (2 Total)

#### Hook 4: useFixedExpenses
**Purpose:** Fixed expense CRUD and split allocation  
**State Variables:**
- `expenses: FixedExpense[]` - Current expenses (from useFinancialState)
- `newExpenseName: string` - Form input
- `newExpenseAmount: string` - Form input
- `newExpenseType: string` - "once" | "monthly" | "2" | "3"
- `newExpenseStart: number` - Start month (0-59)
- `duplicateWarning: string | null` - Duplicate name check
- `splitError: string | null` - Allocation validation error

**Key Functions:**
- `addExpense(name, amount, type, start)`: Validates and adds
- `updateExpense(id, newAmount, scope)`: Updates amount
- `deleteExpense(id)`: Removes expense
- `validateSplit(amount, groc, ent, save)`: Ensures allocation equals amount

**Dependencies:**
- useFinancialState (reads/writes fixed)
- useBudgetValidation (validates impact)

#### Hook 5: useVariableExpenses
**Purpose:** Variable budget wrapper and convenience methods  
**State Variables:**
- `varExp: VarExp` - Budgets and spent (from useFinancialState)

**Key Functions:**
- `getMonthBudget(month)`: Returns {groc, ent, save}
- `getMonthSpent(month)`: Returns {groc, ent}
- `updateMonthBudget(month, category, newAmount)`: Updates budget
- `addSpent(month, category, amount)`: Updates spent tracking

**Dependencies:**
- useFinancialState (reads varExp)

---

### Validation Hook (1 Total)

#### Hook 6: useBudgetValidation
**Purpose:** Budget balance validation and issue detection  
**State Variables:**
- `budgetBalanceIssues: BudgetIssue[]` - Array of invalid months
- `isValidating: boolean` - Validation in-progress flag

**Data Structure (BudgetIssue):**
```typescript
{
  month: number;           // 0-59
  available: number;       // Income - fixed
  totalBudget: number;     // Sum of save + groc + ent
  deficit: number;         // totalBudget - available (always >= 0 for issues)
}
```

**Key Functions:**
- `validateAllMonths()`: Checks all 60 months, returns issues
- `validateMonth(month)`: Checks single month
- `hasIssues()`: Boolean if any invalid
- `getIssueCount()`: Returns issue count
- `clearIssues()`: Resets issues array

**Validation Algorithm:**
```typescript
for each month i:
  available = data[i].inc + data[i].extraInc + (data[i].rolloverIncome || 0) - sum(fixed[i])
  groceries = varExp.grocBudg[i] + grocBonus[i] + grocExtra[i]
  entertainment = varExp.entBudg[i] + entBonus[i] + entExtra[i]
  savings = data[i].save + (data[i].saveBonus || 0) + saveExtra[i]
  total = savings + groceries + entertainment
  
  if total !== available:
    issues.push({month: i, available, totalBudget: total, deficit: Math.abs(...)})
```

**Dependencies:**
- useFinancialState (reads data, fixed, varExp)
- calculateMonthly() for available balance

---

### Modal Hooks (7 Total)

#### Hook 7: useModalState
**Purpose:** Change/delete/transaction modals management  
**State Variables:**
- `showChangeModal: boolean` - Generic change modal
- `showDeleteModal: boolean` - Delete confirmation modal
- `showTransactionModal: boolean` - Transaction history modal
- `modalType: "salary" | "budget" | "expense" | null` - Which modal
- `selectedMonth: number | null` - Context for modal
- `selectedField: string | null` - What field being changed

**Key Functions:**
- `openChangeModal(type, month, field)`: Opens appropriate modal
- `closeChangeModal()`: Closes all modals
- `openDeleteModal(type, id)`: Opens delete confirmation
- `openTransactionModal(category)`: Opens transaction history

**Dependencies:**
- useFinancialState (for context)

#### Hook 8: useBudgetRebalanceModal
**Purpose:** Allocate freed/needed budget amounts  
**State Variables:**
- `showModal: boolean`
- `budgetType: "groc" | "ent"` - Which budget changed
- `change: number` - Amount of change
- `allocations: {save: number, groc: number, ent: number}` - User input
- `validationError: string | null` - Allocation error

**Key Functions:**
- `openModal(type, change)`: Opens with context
- `updateAllocation(category, amount)`: Updates user input
- `validateAllocation()`: Checks total equals change
- `apply()`: Confirms and updates budgets
- `cancel()`: Closes without applying

**Dependencies:**
- useFinancialState (updates varExp)
- useBudgetValidation (re-validates after change)

#### Hook 9: useForceRebalanceModal
**Purpose:** Budget issue recovery with quick-fix options  
**State Variables:**
- `showModal: boolean`
- `issues: BudgetIssue[]` - All problematic months
- `currentIssueIndex: number` - Which issue being fixed
- `quickFixOption: string` - Selected quick-fix type
- `manualAllocations: {save, groc, ent}` - Manual override
- `userSelectedOption: "adjust-save" | "adjust-groc" | "adjust-ent" | "equal-split" | "manual"` - Tracks which option user picked

**Quick-Fix Options:**
1. `"adjust-save"`: `newSave = available - groc - ent`
2. `"adjust-groc"`: `newGroc = available - save - ent`
3. `"adjust-ent"`: `newEnt = available - save - groc`
4. `"equal-split"`: All 3 = available / 3

**Key Functions:**
- `applyQuickFix(option)`: Applies selected fix to current month, records option selection
- `applyManualFix(save, groc, ent)`: Applies manual override to current month, records manual option
- `applyToAllMonths()`: Applies the user's selected option (quick-fix or manual) to ALL problematic months. Only shown when issues.length > 1
- `moveToNextIssue()`: Shows next problematic month
- `cancel()`: Discards changes

**Dependencies:**
- useFinancialState (updates data, varExp)
- useBudgetValidation (re-validates after fix)

#### Hook 10: useSalarySplitModal
**Purpose:** Allocate salary changes across budgets  
**State Variables:**
- `showModal: boolean`
- `oldSalary: number` - Previous value
- `newSalary: number` - New value
- `delta: number` - Calculated difference
- `allocations: {save, groc, ent}` - User split
- `applyToFuture: boolean` - Scope checkbox
- `validationError: string | null`

**Key Functions:**
- `openModal(oldVal, newVal)`: Opens with values
- `updateAllocation(category, amount)`: Updates split
- `applyToSingleMonth()`: Updates current month only
- `applyToAllFuture()`: Updates current and all future months
- `calculateRemaining()`: Shows unallocated amount

**Dependencies:**
- useFinancialState (updates data, varExp)
- useBudgetValidation (validates after apply)

#### Hook 11: useExtraSplitModal
**Purpose:** Allocate extra income across categories  
**State Variables:**
- `showModal: boolean`
- `extraAmount: number` - Total extra income
- `allocations: {save, groc, ent}` - User split
- `applyToAll: boolean` - Apply to all affected months
- `validationError: string | null`

**Key Functions:**
- `openModal(amount)`: Opens with extra income
- `updateAllocation(category, amount)`: Updates split
- `apply()`: Allocates and records transaction
- `calculateRemaining()`: Shows unallocated

**Dependencies:**
- useFinancialState (updates data, transactions)
- useBudgetValidation (validates after apply)

#### Hook 12: useNewExpenseSplitModal
**Purpose:** Allocate new fixed expense cost across budgets  
**State Variables:**
- `showModal: boolean`
- `expenseCost: number` - New expense amount
- `allocations: {save, groc, ent}` - Budget split
- `applyToAll: boolean` - Apply scope
- `validationError: string | null`

**Key Functions:**
- `openModal(cost)`: Opens with expense amount
- `updateAllocation(category, amount)`: Updates split
- `apply()`: Confirms and adds expense
- `calculateRemaining()`: Shows unallocated

**Dependencies:**
- useFixedExpenses (creates expense)
- useFinancialState (updates budgets)

---

## Calculation Engine

### Algorithm: calculateMonthly()
**Location:** lib/calc.ts (208 lines)  
**Input:** `(data, fixed, varExp, autoRollover)`  
**Output:** `CalculationResult[]` (60 MonthlyCalcItem objects)

**Monthly Calculation Steps:**
```
For each month i (0 to 59):

1. Fixed Expenses Sum
   fixedTotal = sum of fixed[j].amts[i] for all j
   
2. Variable Budget Calculation
   grocBudget = varExp.grocBudg[i] + data[i].grocBonus + data[i].grocExtra
   entBudget = varExp.entBudg[i] + data[i].entBonus + data[i].entExtra
   
3. Overspending Detection
   grocOverspend = max(0, varExp.grocSpent[i] - grocBudget)
   entOverspend = max(0, varExp.entSpent[i] - entBudget)
   totalOverspend = grocOverspend + entOverspend
   
4. Actual Savings Calculation
   actualSavings = data[i].save - totalOverspend
   
5. Savings Cascade (If overspending > budgeted savings)
   if actualSavings < 0:
     deficit = -actualSavings
     if data[i-1].savings >= deficit:
       previousSavingsUsed = deficit
       actualSavings = 0
     else:
       previousSavingsUsed = data[i-1].savings
       actualSavings = -(deficit - previousSavingsUsed)
       criticalOverspend = true
   
6. Total Savings (Including previous carryover)
   totalSavings = data[i-1].savings + actualSavings
   
7. Balance Calculation
   balance = data[i].inc + data[i].extraInc + previousSavings - 
             fixedTotal - grocBudget - entBudget
   
8. Set Previous for Next Month
   data[i+1].prev = totalSavings
   
9. Rollover Eligibility
   if today >= monthDate[i]:
     if monthsPassed >= 5 days:
       if !data[i].rolloverProcessed:
         if i > 0 AND (varExp.grocSpent[i-1] < grocBudget OR entSpent[i-1] < entBudget):
           rolloverEligible = true
           
10. Return MonthlyCalcItem with all calculated values
```

**MonthlyCalcItem Structure:**
```typescript
{
  month: number;              // 0-59
  monthLabel: string;         // "December 2025"
  income: number;             // data[i].inc
  extraInc: number;           // data[i].extraInc
  fixedExpenses: number;      // Sum of fixed
  grocBudget: number;         // Includes bonuses/extras
  entBudget: number;          // Includes bonuses/extras
  grocSpent: number;          // From transactions
  entSpent: number;           // From transactions
  savings: number;            // budgeted savings
  actualSavings: number;      // After overspending
  previousSavings: number;    // Carryover from month before
  totalSavings: number;       // Ending savings for month
  balance: number;            // Net after all expenses
  overspending: number;       // Total overspend amount
  criticalOverspend: boolean; // If deficit > all savings
  rolloverEligible: boolean;  // Can rollover unspent budget
  rolloverAmount: number;     // Unspent to add to next month
}
```

---

## Validation & Safety

### V1: Runtime Type Validation
**Where:** lib/validators.ts (227 lines)  
**When:** On Firestore document load  
**What:** Complete schema validation with error collection

**Validation Functions:**
- `validateFinancialDoc()` - Entire document
- `validateDataItem()` - Single month data
- `validateFixedExpense()` - Single expense
- `validateVarExp()` - Budgets and spending
- `validateTransactions()` - Transaction history

**Error Handling:**
- Collects all errors (doesn't stop at first)
- Logs errors for debugging
- Falls back to default values for invalid fields
- Never throws - always returns valid state

**Example Validation:**
```typescript
if (!Array.isArray(data) || data.length !== 60) {
  errors.push("Data must be 60-element array");
  data = createDefaultData();  // Fallback
}

for (let i = 0; i < data.length; i++) {
  if (typeof data[i].inc !== "number" || data[i].inc < 0) {
    errors.push(`data[${i}].inc must be non-negative number`);
    data[i].inc = 0;  // Fallback
  }
}
```

### V2: Budget Balance Validation
**Where:** app/page.tsx via useBudgetValidation hook  
**When:** Before save operation  
**What:** Strict equality check with deficit calculation

**Validation Check:**
```typescript
for each month i:
  available = data[i].inc + data[i].extraInc - sum(fixed[i])
  budgets = data[i].save + varExp.grocBudg[i] + varExp.entBudg[i] +
            (bonuses + extras)
  
  if Math.abs(budgets - available) > 0.01:
    Add to issues: {month, available, budgets, deficit}
```

**Save Gate:**
- Save button disabled if `issues.length > 0`
- Clear error message: "Fix budget balance in N months before saving"
- Shows issue list with amounts

### V3: Input Validation
**Text Inputs (Name):**
- Required, non-empty
- Max 50 characters
- Duplicate check for expenses

**Number Inputs (Amounts):**
- Must be >= 0
- Decimal allowed (Swedish format)
- Max 999,999,999 SEK

**Dropdowns (Type, Month):**
- Must be in valid set
- Type: "once", "monthly", "2", "3"
- Month: 0-59

**Checkbox (Scope):**
- Boolean, default TRUE for most operations

### V4: Split Allocation Validation
**Rule:** Total of allocations must equal amount being split  
**Tolerance:** 0.5 SEK (absorbs floating-point/rounding differences; enforced in `lib/budgetBalance.ts`)  
**UI Feedback:** Real-time total display, disabled Apply if invalid

**Examples:**
- Salary split: `save + groc + ent === delta` (within 0.01)
- Extra income split: `save + groc + ent === extraAmount` (within 0.01)
- Budget split: `allocations === freedAmount` (within 0.01)

---

## Persistence Layer

### Firebase Configuration
**Location:** lib/firebase.ts  
**Exports:** `auth`, `db` (Firestore instance)  
**Auth Method:** Email/Password (with OAuth ready)  
**Database:** Firestore in native mode

### Data Storage Structure

By default the application uses the legacy document `users/{uid}/financial/data`.
The planner also integrates rolling plans behind the build-time flag
`NEXT_PUBLIC_ROLLING_PLANS=true`; the flag is **off by default**. When enabled,
new users create `users/{uid}/financial/rolling`, and existing legacy users can
review and confirm migration after downloading and verifying a complete backup.
The rolling window retains up to five prior salary months, the current month,
and 60 future months.

The repository's unpublished `firestore.rules` denies legacy writes once the
rolling guard document exists and prevents clients from deleting that guard.
Rolling saves, migration, advancement, and reset use server snapshots and
transactions to reject concurrent changes. A failed load blocks editing, and
overlapping saves are rejected. After manual advancement the planner waits for
other unsaved changes and expense drafts before rechecking the window.

Migration and subsequent lifecycle review preserve recorded history and stop
for recurrence, rollover, or projected-budget review where necessary. Expired
recovery marks missing history as untracked and read-only and requires the user
to confirm the opening savings balance. An atomic reset replaces a rolling plan
with an empty 61-month plan anchored to a newly selected salary day, keeping the
guard document.

**Deployment prerequisites:** compare the draft rules with the project's
currently published rules and existing document paths, verify permissions and
old-client protection in the real project, and exercise migration, recovery,
reset, and concurrency end-to-end before enabling the flag. Rules and application
releases must be coordinated; a build with the flag enabled must not be deployed
before compatible rules protect migrated users.
The currently published project rules allow owner writes throughout each user
subtree and do **not** provide this guard. The default database also has
point-in-time recovery disabled. Publishing or restoring rules requires a
separate, reviewed deployment; the backup confirmation remains essential.

**Rollback:** turning the flag off or deploying an older client does not undo
migration. Such clients do not open the rolling plan; compatible rules block
their legacy writes. Keep a rolling-aware build available. Do not remove the
guard or restore old rules as a shortcut.

**Individual backup recovery:** An administrator can restore the complete legacy
JSON backup downloaded before migration using `scripts\restore-financial-backup.mjs`.
This is a full rollback, not a merge: later edits will not be in the restored plan.
The command first saves the current rolling document to a separate new file,
requires explicit confirmation, and atomically restores the legacy document and
removes the guard only if neither document changed. The separately saved rolling
backup can be reinstated using `--reinstate-rolling`; this similarly saves the
current legacy document and replaces it, so subsequent legacy edits are not
merged. The command refuses to overwrite an existing destination or backup file.
Both directions have been tested against the Firestore emulator, not production.

Before either operation, close **all** sessions and old clients for that user and
prevent them from reconnecting until recovery is complete. In particular, after a
legacy restore the guard is absent, so a stale client can overwrite the restored
plan; the tool cannot enforce session closure. Secure both backup files outside
the repository; they contain personal financial data. The tool checks document
identity and basic structure, not backup authenticity or all possible corruption.
Verify that the backup is the intended original before restoring it.

On a trusted administrator machine with Node 24 and Google Cloud CLI installed,
authenticate an account authorized for the project's Firestore database and
run the following from the repository root in PowerShell, substituting the
actual project, user ID, and protected paths. Never paste an access token into a
chat, command argument, or source file.

```powershell
gcloud auth login
$env:FIRESTORE_ADMIN_TOKEN = gcloud auth print-access-token
node scripts\restore-financial-backup.mjs PROJECT_ID USER_ID C:\secure\legacy-backup.json C:\secure\current-rolling-backup.json
Remove-Item Env:\FIRESTORE_ADMIN_TOKEN
```

The new current-backup path must not already exist. Review the warning, close
sessions, and enter the exact project/user confirmation shown by the command.
To reinstate the saved rolling plan instead, supply that backup as the third
argument, a **new** path for the current legacy backup as the fourth, and append
`--reinstate-rolling`. If the command reports that the restore may have committed,
do not retry blindly: inspect both document paths in Firestore and compare them
with the protected backups first. An administrator must resolve any ambiguous
outcome before users reconnect.

The opt-in rules and migration tests require the Firestore emulator. With Firebase
CLI and a compatible Java runtime installed, run
`npx firebase-tools emulators:exec --project demo-budgetplanner --only firestore "npx vitest run --no-file-parallelism tests/integration/firestoreRules.test.ts tests/integration/rollingMigration.test.ts"`.
Run these files sequentially because both clear the same demo database. This uses a
demo project and does not connect to production Firestore.

The browser suite in `e2e/rollingEmulator.e2e.ts` uses an isolated development
server and Auth/Firestore emulators for `demo-budgetplanner`. Start the emulators
on ports 9099 and 8089, start the app on port 3011 with
`NEXT_PUBLIC_FIREBASE_EMULATORS=true` and `NEXT_PUBLIC_ROLLING_PLANS=true`, then
run the suite with `ROLLING_EMULATOR_E2E=1` and
`E2E_BASE_URL=http://localhost:3011`. The emulator setting is ignored in
production builds; the browser suite blocks non-local requests.
```
firestore
└── users/{uid}/
    └── financial/
        └── data
            ├── data: DataItem[]       (60 months)
            ├── fixed: FixedExpense[]  (all expenses)
            ├── varExp: VarExp         (budgets + spent)
            ├── transactions: Transactions (history)
            ├── autoRollover: boolean  (setting)
            ├── startDate: string      ("yyyy-MM-dd", first day of the user's plan, day = salaryDay;
            │                           set once at first save, defaults to the user's currently-active
            │                           salary cycle at registration; absent on documents saved before
            │                           this field existed - see lib/hooks/useMonthSelection.ts
            │                           DEFAULT_START_DATE fallback)
            ├── salaryDay: number      (1-31, day of month the user is paid; chosen during Setup,
            │                           defaults to 25 - see DEFAULT_SALARY_DAY in useFinancialState.ts)
            └── updatedAt: timestamp   (last save time)
```

### Save Operation
**Function:** `saveFinancialData(uid, payload)`  
**Location:** lib/finance.ts (minimal wrapper)  
**Atomicity:** Single document write = atomic
**Timestamp:** `serverTimestamp()` (prevents client clock skew)

**Payload Structure:**
```typescript
{
  data: DataItem[];           // 60-element array
  fixed: FixedExpense[];      // Variable length array
  varExp: VarExp;             // Object with budgets/spent
  transactions: Transactions; // Transaction history
  autoRollover: boolean;      // User preference
  startDate: string;          // "yyyy-MM-dd"; resolved once, then reused on every subsequent save
  salaryDay: number;          // 1-31; day of month the user is paid (default 25)
  updatedAt: Timestamp;       // Server time (not local)
}
```

### Load Operation
**Function:** `getFinancialData(uid)`  
**Location:** lib/finance.ts  
**Process:**
1. Fetch document from Firestore
2. Call `validateFinancialDoc()` (runtime validation)
3. Return validated data or fallback defaults

**Error Handling:**
- Network error: Shows error, suggests retry
- Document not found: Creates new default document
- Validation error: Logs errors, uses fallback values
- Never throws - always returns valid state

### Conflict Resolution
**Scenario:** Remote changed while user offline  
**Detection:** Document version mismatch on save
**User Choice:**
- "Reload": Discard local, fetch remote (force-load)
- "Force Save": Overwrite remote with local

**No Merge:** Simple last-write-wins (no conflict merge logic)

---

## Error Handling & Recovery

### E1: Firestore Connection Errors
**Display:** "Connection error. Please check your internet and try again."  
**Recovery:**
- Retry button available
- Save remains enabled (can try again)
- `hasChanges` flag maintained

### E2: Budget Balance Issues
**Display:** Shows list of months with deficit amounts  
**Recovery:**
- Force Rebalance modal with 4 quick-fix options
- Manual override available
- "Fix All" button for batch fixing

### E3: Validation Error (Inputs)
**Display:** Red border on input + error message  
**Recovery:**
- User corrects input
- Real-time validation feedback
- Action button enabled once valid

### E4: Split Allocation Error
**Display:** "Total must equal X SEK (currently Y)"  
**Recovery:**
- User adjusts allocation
- Running total shows remaining
- Apply button enabled when valid

### E5: Remote Data Changed
**Display:** Conflict modal with timestamps  
**Recovery:**
- Reload (discard local)
- Force Save (overwrite remote)
- No auto-merge

### E6: Rollover Eligibility Check
**Display:** "Rollover eligible in 2 days"  
**Recovery:**
- Manual trigger available
- Auto-trigger after 5-day window
- "Show Rollover" link in analytics

---

## Performance Optimizations

### O1: Memoized Calculations
```typescript
const calculation = useMemo(() => {
  return calculateMonthly(data, fixed, varExp, autoRollover);
}, [data, fixed, varExp, autoRollover]);
```
**Benefit:** Only recalculates when inputs change (50% re-render reduction)  
**Cost:** Minimal memory (~50KB for 60-month result)

### O2: Component Memoization
```typescript
export const IncomeSection = React.memo(({...props}) => {
  // Only re-renders if props change
});
```
**Applied To:** 5 main sections + modal components  
**Benefit:** Prevents cascading re-renders from sibling changes

### O3: Event Handler Optimization
- `useBudgetChange` debounced on blur (not onChange)
- Modal handlers only update on apply (not real-time)
- Undo snapshots only captured before major operations

### O4: Array Operations
- 60-length arrays pre-allocated (no dynamic resizing)
- Index-based access (no searches)
- Batch updates in pendingChanges before apply

### O5: Rendering Optimization
- Modal dialogs outside main render tree (not always rendered)
- Conditional sections (setup wizard vs dashboard)
- Lazy loading potential for long transaction lists

---

## Testing & Quality Assurance

### Test Coverage
- **Status:** 701/701 tests passing (100%)
- **Framework:** Vitest 4.0.16
- **Mocking:** Firebase/Firestore mocked for unit tests

### Type Safety
- **TypeScript Version:** 5.x
- **Coverage:** 100% (zero `any` types)
- **Strict Mode:** Enabled

### Linting
- **Tool:** ESLint + eslint-config-next
- **Status:** 0 errors, 0 warnings
- **Rules:** Standard Next.js + TypeScript

### Build Quality
- **Production Build:** `npm run build` succeeds
- **Bundle Size:** Optimized with code-splitting
- **No Warnings:** Clean build output

---

## Deployment & Operations

### Development Environment
```bash
npm install
npm run dev
# Opens http://localhost:3000
```

### Production Build
```bash
npm run build      # Creates .next/ directory
npm run start      # Starts production server
```

### Environment Variables
- Firebase config (public, safe for frontend)
- No sensitive keys in frontend code

### Monitoring & Logging
- Firestore provides operation logs (Firebase console)
- Client-side errors logged to browser console
- No centralized error tracking (future enhancement)

---

## Future Enhancements

### Potential Features
1. **Multi-level Undo/Redo** - Maintain action history stack
2. **Expense Analytics** - Pie charts, trends, category breakdown
3. **Budget Templates** - Save/load preset allocations
4. **Goal Tracking** - Target savings, spending limits
5. **Mobile App** - React Native or PWA version
6. **Collaborative** - Share budget with spouse/partner
7. **Forecasting** - AI-powered spending predictions
8. **Integration** - Bank account sync, expense auto-categorization

### Architecture Scalability
- Current: Single user, single document, 60-month horizon
- Next: Could extend to multiple projects (separate documents)
- Later: Could add collaborative features (field-level sharing)
- Eventually: Could transition to centralized Redux if complexity grows

---

**End of Document**

Generated: January 4, 2026  
Based on: Complete implementation verification (3,029 lines + 13 hooks + calculation engine)  
Verification Status: 100% accurate against implementation  
Type Coverage: 100% TypeScript (zero `any` types)  
Test Coverage: 701/701 passing (100%)

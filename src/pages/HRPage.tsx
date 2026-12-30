import React, { useMemo, useState } from 'react';
import {
  IdCard,
  UserPlus,
  Search,
  Pencil,
  Eye,
  Trash2,
  Download,
  CalendarCheck,
  CalendarOff,
  Banknote,
  Clock,
  CheckCircle2,
  XCircle,
  Printer,
  ImagePlus,
  Users,
  Building2,
  Phone,
  Mail,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Modal } from '../components/common/Modal';
import { ConfirmModal } from '../components/common/ConfirmModal';
import { PhoneInput } from '../components/common/PhoneInput';
import {
  QuickAddFkButton,
  QuickEmployeeModal,
  QuickStoreModal,
} from '../components/common/QuickEntityModals';
import { formatDate, formatCurrency, generateUuid } from '../utils/formatters';
import { compressImageFileToDataUrl } from '../utils/imageHelper';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { sanitizePhoneForStorage } from '../utils/countryCodes';
import { isValidEmail, isValidPhoneNumber } from '../utils/validators';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { recordAuditEvent } from '../services/auditService';
import { EmployeeBadgeModal } from '../components/hr/EmployeeBadgeModal';
import {
  escapeHtmlForPrint,
  isSafePrintImageSrc,
  printHtmlViaHiddenFrame,
} from '../utils/receiptSecurity';
import type {
  AttendanceStatus,
  Employee,
  EmployeeAttendance,
  EmployeeContractType,
  EmployeeLeave,
  EmployeePayFrequency,
  EmployeePayroll,
  EmployeeStatus,
  Expense,
  LeaveType,
  PayrollPaymentMethod,
} from '../types/database';

type HRTab = 'employees' | 'attendance' | 'leaves' | 'payroll';

const DEPARTMENTS = [
  'Vente & Caisse',
  'Logistique & Stock',
  'Administration',
  'Finance & Comptabilité',
  'Service Client',
  'Livraison',
  'Autre',
];

const CONTRACT_LABELS: Record<EmployeeContractType, string> = {
  cdi: 'CDI (Permanent)',
  cdd: 'CDD (Déterminé)',
  part_time: 'Temps partiel',
  daily: 'Journalier',
  intern: 'Stage',
};

const PAY_FREQUENCY_LABELS: Record<EmployeePayFrequency, string> = {
  monthly: 'Mensuel',
  biweekly: 'Quinzaine',
  weekly: 'Hebdomadaire',
  daily: 'Journalier',
};

const EMPLOYEE_STATUS_META: Record<EmployeeStatus, { label: string; badge: string }> = {
  active: { label: 'Actif', badge: 'bg-emerald-50 text-[#10B981]' },
  on_leave: { label: 'En congé', badge: 'bg-blue-50 text-[#0875F9]' },
  suspended: { label: 'Suspendu', badge: 'bg-amber-50 text-amber-700' },
  terminated: { label: 'Sorti / Terminé', badge: 'bg-red-50 text-[#EF4444]' },
};

const ATTENDANCE_META: Record<AttendanceStatus, { label: string; badge: string }> = {
  present: { label: 'Présent', badge: 'bg-emerald-50 text-[#10B981] border-emerald-200' },
  late: { label: 'En retard', badge: 'bg-amber-50 text-amber-700 border-amber-200' },
  absent: { label: 'Absent', badge: 'bg-red-50 text-[#EF4444] border-red-200' },
  leave: { label: 'En congé', badge: 'bg-blue-50 text-[#0875F9] border-blue-200' },
};

const LEAVE_TYPE_LABELS: Record<LeaveType, string> = {
  annual: 'Congé annuel',
  sick: 'Maladie',
  personal: 'Permission personnelle',
  maternity: 'Maternité / Paternité',
  unpaid: 'Congé sans solde',
};

const PAY_METHOD_LABELS: Record<PayrollPaymentMethod, string> = {
  cash: 'Espèces',
  bank_transfer: 'Virement bancaire',
  mobile_money: 'MonCash / NatCash',
  card: 'Carte',
};

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function currentYearMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

function computeDaysInclusive(startDate: string, endDate: string): number {
  if (!startDate || !endDate) return 1;
  const s = new Date(`${startDate}T00:00:00`);
  const e = new Date(`${endDate}T00:00:00`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e < s) return 1;
  return Math.max(1, Math.round((e.getTime() - s.getTime()) / 86_400_000) + 1);
}

function computeWorkedHours(checkIn?: string, checkOut?: string): number | undefined {
  if (!checkIn || !checkOut) return undefined;
  const [h1, m1] = checkIn.split(':').map(Number);
  const [h2, m2] = checkOut.split(':').map(Number);
  if ([h1, m1, h2, m2].some((v) => Number.isNaN(v))) return undefined;
  const mins = h2 * 60 + m2 - (h1 * 60 + m1);
  if (mins <= 0) return undefined;
  return Math.round((mins / 60) * 100) / 100;
}

function csvCell(val: unknown): string {
  const s = String(val ?? '');
  if (/[",;\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function emailNamePart(value: string, fallback: string): string {
  return (
    value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '') || fallback
  );
}

function generateEmployeeLoginEmail(
  companyName: string,
  employeeName: string,
  usedEmails: string[] = []
): string {
  if (!employeeName.trim()) return '';
  const companyPart = emailNamePart(companyName, 'postech');
  const employeePart = emailNamePart(employeeName, 'employe');
  const base = `${companyPart}.${employeePart}`;
  const used = new Set(usedEmails.map((email) => email.trim().toLowerCase()));
  let candidate = `${base}@gmail.com`;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${base}${suffix}@gmail.com`;
    suffix += 1;
  }
  return candidate;
}

export const HRPage: React.FC = () => {
  const { activeTenantId, activeTenant, settings, stores } = useTenant();
  const { user, hasPermission } = useAuth();
  const { showToast } = useToast();

  const canManageHr = hasPermission('hr.manage') || hasPermission('users.manage');

  const [tab, setTab] = useState<HRTab>('employees');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | EmployeeStatus>('all');
  const [deptFilter, setDeptFilter] = useState<string>('all');

  // Employee Create/Edit Modal state
  const [empModalOpen, setEmpModalOpen] = useState(false);
  const [editingEmpId, setEditingEmpId] = useState<string | null>(null);
  const [empAvatarMode, setEmpAvatarMode] = useState<'file' | 'url'>('file');
  const [empFormError, setEmpFormError] = useState<string | null>(null);
  const [employeeEmailManuallyEdited, setEmployeeEmailManuallyEdited] = useState(false);
  const [empForm, setEmpForm] = useState({
    employee_code: '',
    full_name: '',
    email: '',
    phone: '',
    avatar_url: '',
    job_title: '',
    department: 'Vente & Caisse',
    contract_type: 'cdi' as EmployeeContractType,
    hire_date: todayIsoDate(),
    base_salary: '0',
    pay_frequency: 'monthly' as EmployeePayFrequency,
    status: 'active' as EmployeeStatus,
    store_id: '',
    linked_user_id: '',
    emergency_contact_name: '',
    emergency_contact_phone: '',
    notes: '',
  });

  // Employee Detail, Badge Card & Delete Confirm
  const [detailEmp, setDetailEmp] = useState<Employee | null>(null);
  const [badgeEmp, setBadgeEmp] = useState<Employee | null>(null);
  const [deleteEmpTarget, setDeleteEmpTarget] = useState<Employee | null>(null);

  // Attendance tab state
  const [attendanceDate, setAttendanceDate] = useState<string>(todayIsoDate());
  const [attModalOpen, setAttModalOpen] = useState(false);
  const [attForm, setAttForm] = useState({
    employee_id: '',
    attendance_date: todayIsoDate(),
    status: 'present' as AttendanceStatus,
    check_in: '08:00',
    check_out: '17:00',
    notes: '',
  });

  // Leave tab state
  const [leaveModalOpen, setLeaveModalOpen] = useState(false);
  const [leaveFormError, setLeaveFormError] = useState<string | null>(null);
  const [leaveForm, setLeaveForm] = useState({
    employee_id: '',
    leave_type: 'annual' as LeaveType,
    start_date: todayIsoDate(),
    end_date: todayIsoDate(),
    reason: '',
  });

  // Payroll tab state
  const [payrollPeriod, setPayrollPeriod] = useState<string>(currentYearMonth());
  const [payrollModalOpen, setPayrollModalOpen] = useState(false);
  const [payrollFormError, setPayrollFormError] = useState<string | null>(null);
  const [payrollForm, setPayrollForm] = useState({
    employee_id: '',
    period_month: currentYearMonth(),
    base_salary: '0',
    bonuses: '0',
    deductions: '0',
    payment_method: 'cash' as PayrollPaymentMethod,
    notes: '',
  });
  const [payConfirmTarget, setPayConfirmTarget] = useState<EmployeePayroll | null>(null);
  const [logExpenseOnPay, setLogExpenseOnPay] = useState(true);
  const [quickStoreOpen, setQuickStoreOpen] = useState(false);
  const [quickEmployeeTarget, setQuickEmployeeTarget] = useState<'att' | 'leave' | 'payroll' | null>(null);

  // Dexie live queries
  const employees =
    useLiveQuery(
      () => db.employees.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];

  const attendances =
    useLiveQuery(
      () => db.employeeAttendances.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];

  const leaves =
    useLiveQuery(
      () => db.employeeLeaves.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];

  const payrolls =
    useLiveQuery(
      () => db.employeePayrolls.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];

  const tenantUsers =
    useLiveQuery(
      () => db.tenantUsers.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];

  const profiles = useLiveQuery(() => db.profiles.toArray(), []) || [];

  const currency = settings?.currency || 'HTG';
  const locale = settings?.locale || 'fr-FR';

  const activeEmployees = useMemo(
    () => employees.filter((e) => e.status === 'active'),
    [employees]
  );

  const monthlyPayrollEstimate = useMemo(() => {
    return activeEmployees.reduce((sum, emp) => {
      if (emp.pay_frequency === 'monthly') return sum + emp.base_salary;
      if (emp.pay_frequency === 'biweekly') return sum + emp.base_salary * 2;
      if (emp.pay_frequency === 'weekly') return sum + emp.base_salary * 4;
      if (emp.pay_frequency === 'daily') return sum + emp.base_salary * 26;
      return sum + emp.base_salary;
    }, 0);
  }, [activeEmployees]);

  const todayAttendances = useMemo(() => {
    const today = todayIsoDate();
    return attendances.filter((a) => a.attendance_date === today);
  }, [attendances]);

  const presentTodayCount = useMemo(
    () => todayAttendances.filter((a) => a.status === 'present' || a.status === 'late').length,
    [todayAttendances]
  );

  const pendingLeavesCount = useMemo(
    () => leaves.filter((l) => l.status === 'pending').length,
    [leaves]
  );

  const filteredEmployees = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...employees]
      .sort((a, b) => a.full_name.localeCompare(b.full_name))
      .filter((emp) => {
        if (statusFilter !== 'all' && emp.status !== statusFilter) return false;
        if (deptFilter !== 'all' && emp.department !== deptFilter) return false;
        if (!q) return true;
        return (
          emp.full_name.toLowerCase().includes(q) ||
          emp.employee_code.toLowerCase().includes(q) ||
          emp.job_title.toLowerCase().includes(q) ||
          emp.department.toLowerCase().includes(q) ||
          (emp.email || '').toLowerCase().includes(q) ||
          (emp.phone || '').toLowerCase().includes(q)
        );
      });
  }, [employees, searchQuery, statusFilter, deptFilter]);

  const attendancesForDate = useMemo(() => {
    const map = new Map<string, EmployeeAttendance>();
    attendances
      .filter((a) => a.attendance_date === attendanceDate)
      .forEach((a) => map.set(a.employee_id, a));
    return map;
  }, [attendances, attendanceDate]);

  const payrollsForPeriod = useMemo(() => {
    return payrolls
      .filter((p) => p.period_month === payrollPeriod)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }, [payrolls, payrollPeriod]);

  const nextEmployeeCode = () => {
    const nextNum = employees.length + 1;
    return `EMP-${String(nextNum).padStart(3, '0')}`;
  };

  const openNewEmployeeModal = () => {
    setEditingEmpId(null);
    setEmpFormError(null);
    setEmployeeEmailManuallyEdited(false);
    setEmpAvatarMode('file');
    const defaultStore = stores.find((s) => s.is_default) || stores[0];
    setEmpForm({
      employee_code: nextEmployeeCode(),
      full_name: '',
      email: '',
      phone: '',
      avatar_url: '',
      job_title: '',
      department: 'Vente & Caisse',
      contract_type: 'cdi',
      hire_date: todayIsoDate(),
      base_salary: '0',
      pay_frequency: 'monthly',
      status: 'active',
      store_id: defaultStore?.id || '',
      linked_user_id: '',
      emergency_contact_name: '',
      emergency_contact_phone: '',
      notes: '',
    });
    setEmpModalOpen(true);
  };

  const openEditEmployeeModal = (emp: Employee) => {
    setEditingEmpId(emp.id);
    setEmpFormError(null);
    setEmpAvatarMode(emp.avatar_url && !emp.avatar_url.startsWith('data:') ? 'url' : 'file');
    const generatedEmail = generateEmployeeLoginEmail(
      activeTenant?.name || '',
      emp.full_name,
      employees.filter((item) => item.id !== emp.id).map((item) => item.email || '')
    );
    setEmployeeEmailManuallyEdited(Boolean(emp.email && emp.email.toLowerCase() !== generatedEmail));
    setEmpForm({
      employee_code: emp.employee_code || '',
      full_name: emp.full_name || '',
      email: emp.email || generatedEmail,
      phone: emp.phone || '',
      avatar_url: emp.avatar_url || '',
      job_title: emp.job_title || '',
      department: emp.department || '',
      contract_type: emp.contract_type || 'cdi',
      hire_date: emp.hire_date || '',
      base_salary: String(emp.base_salary ?? 0),
      pay_frequency: emp.pay_frequency || 'monthly',
      status: emp.status || 'active',
      store_id: emp.store_id || '',
      linked_user_id: emp.linked_user_id || '',
      emergency_contact_name: emp.emergency_contact_name || '',
      emergency_contact_phone: emp.emergency_contact_phone || '',
      notes: emp.notes || '',
    });
    setEmpModalOpen(true);
  };

  const handleSaveEmployee = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canManageHr) return;
    setEmpFormError(null);
    const missingErr = validateFormRequiredFields(e.currentTarget);
    if (missingErr) {
      setEmpFormError(missingErr);
      return;
    }

    const cleanName = empForm.full_name.trim();
    const cleanCode = empForm.employee_code.trim().toUpperCase();
    const cleanEmail = empForm.email.trim().toLowerCase();
    if (!isValidEmail(cleanEmail)) {
      setEmpFormError('Une adresse e-mail de connexion valide est obligatoire.');
      return;
    }
    const duplicateEmail = employees.find(
      (item) => item.id !== editingEmpId && item.email?.trim().toLowerCase() === cleanEmail
    );
    if (duplicateEmail) {
      setEmpFormError(`Cette adresse de connexion est déjà attribuée à ${duplicateEmail.full_name}.`);
      return;
    }
    const cleanPhone = sanitizePhoneForStorage(empForm.phone);
    if (cleanPhone && !isValidPhoneNumber(cleanPhone)) {
      setEmpFormError('Numéro de téléphone invalide (7 à 15 chiffres uniquement, aucun texte).');
      return;
    }
    const cleanEmergencyPhone = sanitizePhoneForStorage(empForm.emergency_contact_phone);
    if (cleanEmergencyPhone && !isValidPhoneNumber(cleanEmergencyPhone)) {
      setEmpFormError("Téléphone d'urgence invalide (7 à 15 chiffres uniquement, aucun texte).");
      return;
    }
    const salary = Number(empForm.base_salary);
    if (Number.isNaN(salary) || salary < 0) {
      setEmpFormError('Le salaire de base doit être supérieur ou égal à 0.');
      return;
    }

    const duplicateCode = employees.find(
      (item) =>
        item.employee_code.toUpperCase() === cleanCode && item.id !== editingEmpId
    );
    if (duplicateCode) {
      setEmpFormError(`Le matricule ${cleanCode} est déjà attribué à ${duplicateCode.full_name}.`);
      return;
    }

    const now = new Date().toISOString();
    const selectedStore = stores.find((s) => s.id === empForm.store_id);
    const existing = editingEmpId ? employees.find((item) => item.id === editingEmpId) : undefined;

    const record: Employee = {
      id: editingEmpId || generateUuid(),
      tenant_id: activeTenantId,
      employee_code: cleanCode,
      full_name: cleanName,
      email: cleanEmail || undefined,
      phone: sanitizePhoneForStorage(empForm.phone) || undefined,
      avatar_url: empForm.avatar_url.trim() || undefined,
      job_title: empForm.job_title.trim(),
      department: empForm.department,
      contract_type: empForm.contract_type,
      hire_date: empForm.hire_date,
      base_salary: Math.round(salary * 100) / 100,
      pay_frequency: empForm.pay_frequency,
      status: empForm.status,
      store_id: selectedStore?.id || undefined,
      store_name: selectedStore?.name || undefined,
      linked_user_id: empForm.linked_user_id || undefined,
      emergency_contact_name: empForm.emergency_contact_name.trim() || undefined,
      emergency_contact_phone: sanitizePhoneForStorage(empForm.emergency_contact_phone) || undefined,
      notes: empForm.notes.trim() || undefined,
      created_at: existing?.created_at || now,
      updated_at: now,
    };

    await db.employees.put(record);
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'employees',
      operation: 'upsert',
      recordId: record.id,
      payload: record,
    });
    await recordAuditEvent({
      tenantId: activeTenantId,
      userId: user?.id || '',
      userName: user?.full_name || 'Admin',
      operationType: editingEmpId ? 'employee_update' : 'employee_create',
      action: `${editingEmpId ? 'Mise à jour' : 'Nouvel'} employé : ${record.full_name}`,
      entityType: 'employee',
      entityId: record.id,
      entityLabel: `${record.employee_code} · ${record.full_name}`,
      newValue: `${record.job_title} (${record.department})`,
      severity: 'info',
    });

    setEmpModalOpen(false);
    showToast(
      editingEmpId ? 'Dossier employé mis à jour' : 'Employé ajouté',
      `${record.full_name} (${record.employee_code}) enregistré avec succès.`,
      'success'
    );
  };

  const handleDeleteEmployee = async () => {
    if (!deleteEmpTarget || !canManageHr) return;
    const target = deleteEmpTarget;
    await db.transaction(
      'rw',
      [db.employees, db.employeeAttendances, db.employeeLeaves, db.employeePayrolls],
      async () => {
        await db.employeeAttendances.where('employee_id').equals(target.id).delete();
        await db.employeeLeaves.where('employee_id').equals(target.id).delete();
        await db.employeePayrolls.where('employee_id').equals(target.id).delete();
        await db.employees.delete(target.id);
      }
    );
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'employees',
      operation: 'delete',
      recordId: target.id,
      payload: { id: target.id, tenant_id: activeTenantId },
    });
    await recordAuditEvent({
      tenantId: activeTenantId,
      userId: user?.id || '',
      userName: user?.full_name || 'Admin',
      operationType: 'employee_update',
      action: `Suppression fiche employé : ${target.full_name}`,
      entityType: 'employee',
      entityId: target.id,
      entityLabel: `${target.employee_code} · ${target.full_name}`,
      severity: 'warning',
    });
    setDeleteEmpTarget(null);
    if (detailEmp?.id === target.id) setDetailEmp(null);
    showToast('Employé supprimé', `La fiche de ${target.full_name} a été supprimée.`, 'info');
  };

  const handleExportEmployeesCsv = () => {
    const header = [
      'Matricule',
      'Nom complet',
      'Poste',
      'Département',
      'Contrat',
      'Date embauche',
      'Salaire base',
      'Fréquence',
      'Statut',
      'Magasin',
      'Téléphone',
      'Email',
    ].join(';');
    const lines = filteredEmployees.map((emp) =>
      [
        csvCell(emp.employee_code),
        csvCell(emp.full_name),
        csvCell(emp.job_title),
        csvCell(emp.department),
        csvCell(CONTRACT_LABELS[emp.contract_type]),
        csvCell(emp.hire_date),
        csvCell(emp.base_salary),
        csvCell(PAY_FREQUENCY_LABELS[emp.pay_frequency]),
        csvCell(EMPLOYEE_STATUS_META[emp.status].label),
        csvCell(emp.store_name || ''),
        csvCell(emp.phone || ''),
        csvCell(emp.email || ''),
      ].join(';')
    );
    const blob = new Blob(['\uFEFF' + [header, ...lines].join('\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `employes_${todayIsoDate()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Export CSV prêt', `${filteredEmployees.length} fiche(s) exportée(s).`, 'success');
  };

  const handleQuickAttendance = async (emp: Employee, status: AttendanceStatus) => {
    if (!canManageHr) return;
    const now = new Date().toISOString();
    const existing = attendancesForDate.get(emp.id);
    const defaultIn = status === 'present' || status === 'late' ? existing?.check_in || '08:00' : undefined;
    const defaultOut = status === 'present' || status === 'late' ? existing?.check_out || '17:00' : undefined;

    const record: EmployeeAttendance = {
      id: existing?.id || generateUuid(),
      tenant_id: activeTenantId,
      employee_id: emp.id,
      employee_name: emp.full_name,
      attendance_date: attendanceDate,
      status,
      check_in: defaultIn,
      check_out: defaultOut,
      hours_worked: computeWorkedHours(defaultIn, defaultOut),
      notes: existing?.notes,
      recorded_by: user?.id,
      created_at: existing?.created_at || now,
      updated_at: now,
    };

    await db.employeeAttendances.put(record);
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'employee_attendances',
      operation: 'upsert',
      recordId: record.id,
      payload: record,
    });
    showToast(
      'Pointage enregistré',
      `${emp.full_name} : ${ATTENDANCE_META[status].label} (${attendanceDate}).`,
      'success'
    );
  };

  const handleSaveCustomAttendance = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canManageHr) return;
    const missingErr = validateFormRequiredFields(e.currentTarget);
    if (missingErr) {
      showToast('Champs requis', missingErr, 'error');
      return;
    }
    const emp = employees.find((item) => item.id === attForm.employee_id);
    if (!emp) return;

    const existing = attendances.find(
      (a) => a.employee_id === emp.id && a.attendance_date === attForm.attendance_date
    );
    const now = new Date().toISOString();
    const checkIn =
      attForm.status === 'present' || attForm.status === 'late' ? attForm.check_in || undefined : undefined;
    const checkOut =
      attForm.status === 'present' || attForm.status === 'late' ? attForm.check_out || undefined : undefined;

    const record: EmployeeAttendance = {
      id: existing?.id || generateUuid(),
      tenant_id: activeTenantId,
      employee_id: emp.id,
      employee_name: emp.full_name,
      attendance_date: attForm.attendance_date,
      status: attForm.status,
      check_in: checkIn,
      check_out: checkOut,
      hours_worked: computeWorkedHours(checkIn, checkOut),
      notes: attForm.notes.trim() || undefined,
      recorded_by: user?.id,
      created_at: existing?.created_at || now,
      updated_at: now,
    };

    await db.employeeAttendances.put(record);
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'employee_attendances',
      operation: 'upsert',
      recordId: record.id,
      payload: record,
    });
    setAttModalOpen(false);
    showToast('Pointage enregistré', `${emp.full_name} mis à jour.`, 'success');
  };

  const handleSaveLeave = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canManageHr) return;
    setLeaveFormError(null);
    const missingErr = validateFormRequiredFields(e.currentTarget);
    if (missingErr) {
      setLeaveFormError(missingErr);
      return;
    }
    const emp = employees.find((item) => item.id === leaveForm.employee_id);
    if (!emp) {
      setLeaveFormError('Veuillez sélectionner un employé.');
      return;
    }
    if (leaveForm.end_date < leaveForm.start_date) {
      setLeaveFormError('La date de fin doit être postérieure ou égale à la date de début.');
      return;
    }
    const now = new Date().toISOString();
    const daysCount = computeDaysInclusive(leaveForm.start_date, leaveForm.end_date);
    const record: EmployeeLeave = {
      id: generateUuid(),
      tenant_id: activeTenantId,
      employee_id: emp.id,
      employee_name: emp.full_name,
      leave_type: leaveForm.leave_type,
      start_date: leaveForm.start_date,
      end_date: leaveForm.end_date,
      days_count: daysCount,
      status: 'pending',
      reason: leaveForm.reason.trim() || undefined,
      created_at: now,
      updated_at: now,
    };

    await db.employeeLeaves.put(record);
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'employee_leaves',
      operation: 'upsert',
      recordId: record.id,
      payload: record,
    });
    await recordAuditEvent({
      tenantId: activeTenantId,
      userId: user?.id || '',
      userName: user?.full_name || 'Admin',
      operationType: 'hr_leave',
      action: `Demande de congé : ${emp.full_name} (${daysCount} j)`,
      entityType: 'employee_leave',
      entityId: record.id,
      entityLabel: emp.full_name,
      severity: 'info',
    });

    setLeaveModalOpen(false);
    showToast('Demande enregistrée', `${emp.full_name} · ${daysCount} jour(s).`, 'success');
  };

  const handleLeaveDecision = async (leave: EmployeeLeave, decision: 'approved' | 'rejected') => {
    if (!canManageHr) return;
    const now = new Date().toISOString();
    const updated: EmployeeLeave = {
      ...leave,
      status: decision,
      approved_by: user?.full_name || 'Admin',
      approved_at: now,
      updated_at: now,
    };
    await db.employeeLeaves.put(updated);
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'employee_leaves',
      operation: 'upsert',
      recordId: updated.id,
      payload: updated,
    });
    if (decision === 'approved') {
      const emp = employees.find((e) => e.id === leave.employee_id);
      const today = todayIsoDate();
      if (emp && leave.start_date <= today && leave.end_date >= today && emp.status === 'active') {
        const updatedEmp: Employee = { ...emp, status: 'on_leave', updated_at: now };
        await db.employees.put(updatedEmp);
        await enqueueSyncOperation({
          tenantId: activeTenantId,
          tableName: 'employees',
          operation: 'upsert',
          recordId: updatedEmp.id,
          payload: updatedEmp,
        });
      }
    }
    await recordAuditEvent({
      tenantId: activeTenantId,
      userId: user?.id || '',
      userName: user?.full_name || 'Admin',
      operationType: 'hr_leave',
      action: `Congé ${decision === 'approved' ? 'approuvé' : 'refusé'} : ${leave.employee_name}`,
      entityType: 'employee_leave',
      entityId: leave.id,
      entityLabel: leave.employee_name,
      severity: 'info',
    });
    showToast(
      decision === 'approved' ? 'Congé approuvé' : 'Congé refusé',
      `${leave.employee_name} (${leave.days_count} jour(s)).`,
      decision === 'approved' ? 'success' : 'info'
    );
  };

  const handleGenerateBulkPayroll = async () => {
    if (!canManageHr) return;
    const existingEmpIds = new Set(payrollsForPeriod.map((p) => p.employee_id));
    const candidates = employees.filter(
      (e) => (e.status === 'active' || e.status === 'on_leave') && !existingEmpIds.has(e.id)
    );
    if (candidates.length === 0) {
      showToast(
        'Paie déjà générée',
        `Tous les employés actifs ont déjà un bulletin pour ${payrollPeriod}.`,
        'info'
      );
      return;
    }

    const now = new Date().toISOString();
    const createdPayrolls: EmployeePayroll[] = candidates.map((emp, idx) => ({
      id: generateUuid(),
      tenant_id: activeTenantId,
      payroll_number: `PAY-${payrollPeriod.replace('-', '')}-${String(payrollsForPeriod.length + idx + 1).padStart(3, '0')}`,
      employee_id: emp.id,
      employee_name: emp.full_name,
      job_title: emp.job_title,
      period_month: payrollPeriod,
      base_salary: emp.base_salary,
      bonuses: 0,
      deductions: 0,
      net_salary: emp.base_salary,
      payment_method: 'cash',
      status: 'draft',
      created_by: user?.id,
      created_at: now,
      updated_at: now,
    }));

    await db.employeePayrolls.bulkPut(createdPayrolls);
    for (const pr of createdPayrolls) {
      await enqueueSyncOperation({
        tenantId: activeTenantId,
        tableName: 'employee_payrolls',
        operation: 'upsert',
        recordId: pr.id,
        payload: pr,
      });
    }
    showToast(
      'Bulletins générés',
      `${createdPayrolls.length} fiche(s) de paie créée(s) en brouillon pour ${payrollPeriod}.`,
      'success'
    );
  };

  const handleSaveSinglePayroll = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canManageHr) return;
    setPayrollFormError(null);
    const missingErr = validateFormRequiredFields(e.currentTarget);
    if (missingErr) {
      setPayrollFormError(missingErr);
      return;
    }
    const emp = employees.find((item) => item.id === payrollForm.employee_id);
    if (!emp) {
      setPayrollFormError('Veuillez sélectionner un employé.');
      return;
    }
    const base = Math.max(0, Number(payrollForm.base_salary) || 0);
    const bonuses = Math.max(0, Number(payrollForm.bonuses) || 0);
    const deductions = Math.max(0, Number(payrollForm.deductions) || 0);
    const net = Math.max(0, Math.round((base + bonuses - deductions) * 100) / 100);
    const now = new Date().toISOString();

    const record: EmployeePayroll = {
      id: generateUuid(),
      tenant_id: activeTenantId,
      payroll_number: `PAY-${payrollForm.period_month.replace('-', '')}-${String(payrolls.length + 1).padStart(3, '0')}`,
      employee_id: emp.id,
      employee_name: emp.full_name,
      job_title: emp.job_title,
      period_month: payrollForm.period_month,
      base_salary: base,
      bonuses,
      deductions,
      net_salary: net,
      payment_method: payrollForm.payment_method,
      status: 'draft',
      notes: payrollForm.notes.trim() || undefined,
      created_by: user?.id,
      created_at: now,
      updated_at: now,
    };

    await db.employeePayrolls.put(record);
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'employee_payrolls',
      operation: 'upsert',
      recordId: record.id,
      payload: record,
    });
    setPayrollPeriod(payrollForm.period_month);
    setPayrollModalOpen(false);
    showToast('Bulletin ajouté', `${emp.full_name} · Net : ${formatCurrency(net, currency, locale)}`, 'success');
  };

  const handleMarkPayrollPaid = async () => {
    if (!payConfirmTarget || !canManageHr) return;
    const target = payConfirmTarget;
    const now = new Date().toISOString();
    let expenseId: string | undefined = target.expense_id;

    if (logExpenseOnPay && target.net_salary > 0) {
      const expMethod = target.payment_method === 'bank_transfer' ? 'cash' : target.payment_method;
      const newExpense: Expense = {
        id: generateUuid(),
        tenant_id: activeTenantId,
        category: 'Salaires & RH',
        amount: target.net_salary,
        payment_method: expMethod,
        description: `Salaire ${target.period_month} — ${target.employee_name} (${target.payroll_number})`,
        expense_date: todayIsoDate(),
        user_id: user?.id || '',
        user_name: user?.full_name || 'Admin',
        created_at: now,
      };
      expenseId = newExpense.id;
      await db.expenses.put(newExpense);
      await enqueueSyncOperation({
        tenantId: activeTenantId,
        tableName: 'expenses',
        operation: 'upsert',
        recordId: newExpense.id,
        payload: newExpense,
      });
    }

    const updated: EmployeePayroll = {
      ...target,
      status: 'paid',
      paid_at: now,
      expense_id: expenseId,
      updated_at: now,
    };
    await db.employeePayrolls.put(updated);
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'employee_payrolls',
      operation: 'upsert',
      recordId: updated.id,
      payload: updated,
    });
    await recordAuditEvent({
      tenantId: activeTenantId,
      userId: user?.id || '',
      userName: user?.full_name || 'Admin',
      operationType: 'hr_payroll',
      action: `Paiement salaire : ${target.employee_name} (${target.period_month})`,
      entityType: 'employee_payroll',
      entityId: updated.id,
      entityLabel: updated.payroll_number,
      newValue: formatCurrency(updated.net_salary, currency, locale),
      severity: 'info',
    });
    setPayConfirmTarget(null);
    showToast(
      'Salaire payé',
      `${target.employee_name} marqué payé${logExpenseOnPay ? ' et enregistré en dépense Trésorerie' : ''}.`,
      'success'
    );
  };

  const handlePrintPayslip = async (payroll: EmployeePayroll) => {
    const emp = employees.find((e) => e.id === payroll.employee_id);
    const companyLogo = isSafePrintImageSrc(activeTenant?.logo_url)
      ? `<img src="${escapeHtmlForPrint(activeTenant?.logo_url)}" alt="Logo" style="height:44px;object-fit:contain;" />`
      : '';
    const html = `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <title>Bulletin de paie ${escapeHtmlForPrint(payroll.payroll_number)}</title>
  <style>
    body { font-family: Arial, sans-serif; color: #0f172a; margin: 28px; font-size: 13px; }
    .header { display:flex; justify-content:space-between; align-items:center; border-bottom:2px solid #071F49; padding-bottom:14px; margin-bottom:20px; }
    .title { font-size:20px; font-weight:800; color:#071F49; }
    .meta { display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-bottom:20px; background:#f8fafc; padding:14px; border-radius:8px; border:1px solid #e2e8f0; }
    table { width:100%; border-collapse:collapse; margin-top:10px; }
    th, td { border:1px solid #cbd5e1; padding:10px; text-align:left; }
    th { background:#071F49; color:#ffffff; font-size:12px; }
    .num { text-align:right; font-variant-numeric:tabular-nums; }
    .net { font-size:16px; font-weight:800; color:#0875F9; background:#eff6ff; }
    .footer { margin-top:34px; display:flex; justify-content:space-between; font-size:12px; color:#475569; }
  </style>
</head>
<body>
  <div class="header">
    <div>
      ${companyLogo}
      <div class="title">${escapeHtmlForPrint(activeTenant?.name || 'POS_TECH')}</div>
      <div>${escapeHtmlForPrint(activeTenant?.address || '')} ${escapeHtmlForPrint(activeTenant?.city || '')}</div>
    </div>
    <div style="text-align:right;">
      <div style="font-size:16px;font-weight:800;color:#0875F9;">BULLETIN DE PAIE</div>
      <div>N° ${escapeHtmlForPrint(payroll.payroll_number)}</div>
      <div>Période : <strong>${escapeHtmlForPrint(payroll.period_month)}</strong></div>
      <div>Statut : <strong>${payroll.status === 'paid' ? 'PAYÉ' : 'BROUILLON'}</strong></div>
    </div>
  </div>

  <div class="meta">
    <div>
      <div><strong>Employé :</strong> ${escapeHtmlForPrint(payroll.employee_name)}</div>
      <div><strong>Matricule :</strong> ${escapeHtmlForPrint(emp?.employee_code || '—')}</div>
      <div><strong>Poste :</strong> ${escapeHtmlForPrint(payroll.job_title || emp?.job_title || '—')}</div>
    </div>
    <div>
      <div><strong>Département :</strong> ${escapeHtmlForPrint(emp?.department || '—')}</div>
      <div><strong>Mode de paiement :</strong> ${escapeHtmlForPrint(PAY_METHOD_LABELS[payroll.payment_method])}</div>
      <div><strong>Date de paiement :</strong> ${payroll.paid_at ? escapeHtmlForPrint(formatDate(payroll.paid_at)) : 'Non encore payé'}</div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th>Rubrique</th>
        <th class="num">Montant (${escapeHtmlForPrint(currency)})</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td>Salaire de base</td>
        <td class="num">${escapeHtmlForPrint(formatCurrency(payroll.base_salary, currency, locale))}</td>
      </tr>
      <tr>
        <td>Primes &amp; Commissions (+)</td>
        <td class="num">+ ${escapeHtmlForPrint(formatCurrency(payroll.bonuses, currency, locale))}</td>
      </tr>
      <tr>
        <td>Retenues &amp; Avances (-)</td>
        <td class="num">- ${escapeHtmlForPrint(formatCurrency(payroll.deductions, currency, locale))}</td>
      </tr>
      <tr class="net">
        <td>NET À PAYER</td>
        <td class="num">${escapeHtmlForPrint(formatCurrency(payroll.net_salary, currency, locale))}</td>
      </tr>
    </tbody>
  </table>

  <div class="footer">
    <div>Signature Employeur : _______________________</div>
    <div>Signature Employé : _______________________</div>
  </div>
</body>
</html>`;
    await printHtmlViaHiddenFrame(html);
  };

  return (
    <div className="space-y-5 max-w-[1600px] mx-auto">
      {/* Header & Tabs */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49] flex items-center gap-2.5">
            <IdCard className="w-6 h-6 text-[#0875F9]" />
            Ressources Humaines (RH)
          </h1>
          <p className="text-sm text-slate-500">
            Annuaire des employés, pointages quotidiens, congés et gestion de la paie.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap bg-white p-1 rounded-xl border border-slate-200">
            {[
              { id: 'employees', label: 'Employés', icon: Users },
              { id: 'attendance', label: 'Présences', icon: CalendarCheck },
              { id: 'leaves', label: `Congés${pendingLeavesCount > 0 ? ` (${pendingLeavesCount})` : ''}`, icon: CalendarOff },
              { id: 'payroll', label: 'Paie & Salaires', icon: Banknote },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id as HRTab)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                    tab === item.id ? 'bg-[#0875F9] text-white' : 'text-slate-600 hover:text-[#071F49]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                </button>
              );
            })}
          </div>

          {canManageHr && tab === 'employees' && (
            <button
              type="button"
              onClick={openNewEmployeeModal}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold"
            >
              <UserPlus className="w-4 h-4" /> Nouvel employé
            </button>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">Effectif actif</p>
            <p className="text-2xl font-extrabold text-[#071F49] mt-0.5 tabular-nums">
              {activeEmployees.length}{' '}
              <span className="text-xs font-semibold text-slate-400">/ {employees.length}</span>
            </p>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-[#0875F9]/10 text-[#0875F9] flex items-center justify-center">
            <Users className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">Masse salariale mensuelle est.</p>
            <p className="text-2xl font-extrabold text-[#071F49] mt-0.5 tabular-nums">
              {formatCurrency(monthlyPayrollEstimate, currency, locale)}
            </p>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-emerald-50 text-[#10B981] flex items-center justify-center">
            <Banknote className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">Présents aujourd&apos;hui</p>
            <p className="text-2xl font-extrabold text-[#071F49] mt-0.5 tabular-nums">
              {presentTodayCount}{' '}
              <span className="text-xs font-semibold text-slate-400">/ {activeEmployees.length}</span>
            </p>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-blue-50 text-[#0875F9] flex items-center justify-center">
            <CalendarCheck className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">Congés en attente</p>
            <p className="text-2xl font-extrabold text-[#071F49] mt-0.5 tabular-nums">
              {pendingLeavesCount}
            </p>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-amber-50 text-[#F59E0B] flex items-center justify-center">
            <Clock className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* TAB 1: EMPLOYEES DIRECTORY */}
      {tab === 'employees' && (
        <div className="space-y-3.5">
          <div className="bg-white rounded-2xl border border-slate-200/80 p-3.5 flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Rechercher par nom, matricule, poste, téléphone..."
                className="w-full rounded-xl border border-slate-200 pl-9 pr-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>

            <select
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-[#071F49] bg-white"
            >
              <option value="all">Tous les départements</option>
              {DEPARTMENTS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | EmployeeStatus)}
              className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-[#071F49] bg-white"
            >
              <option value="all">Tous les statuts</option>
              <option value="active">Actifs</option>
              <option value="on_leave">En congé</option>
              <option value="suspended">Suspendus</option>
              <option value="terminated">Sortis</option>
            </select>

            <button
              type="button"
              onClick={handleExportEmployeesCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-[#071F49] hover:bg-slate-50"
            >
              <Download className="w-3.5 h-3.5 text-[#0875F9]" />
              Export CSV
            </button>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                  <tr>
                    <th className="py-3 px-4">Employé</th>
                    <th className="py-3 px-4">Poste &amp; Département</th>
                    <th className="py-3 px-4">Contrat</th>
                    <th className="py-3 px-4">Salaire de base</th>
                    <th className="py-3 px-4">Statut</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredEmployees.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-12 text-center text-slate-400">
                        {employees.length === 0
                          ? 'Aucun employé enregistré. Cliquez sur « Nouvel employé » pour démarrer.'
                          : 'Aucun employé ne correspond à votre recherche.'}
                      </td>
                    </tr>
                  ) : (
                    filteredEmployees.map((emp) => {
                      const statusMeta = EMPLOYEE_STATUS_META[emp.status];
                      return (
                        <tr key={emp.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-3">
                              {emp.avatar_url ? (
                                <img
                                  src={emp.avatar_url}
                                  alt={emp.full_name}
                                  className="w-9 h-9 rounded-full object-cover border border-slate-200 shrink-0"
                                />
                              ) : (
                                <div className="w-9 h-9 rounded-full bg-[#0875F9]/15 text-[#0875F9] font-bold text-xs flex items-center justify-center shrink-0">
                                  {emp.full_name.slice(0, 2).toUpperCase()}
                                </div>
                              )}
                              <div className="min-w-0">
                                <p className="font-bold text-[#071F49] truncate">{emp.full_name}</p>
                                <p className="text-[11px] text-slate-400">
                                  {emp.employee_code}
                                  {emp.phone ? ` · ${emp.phone}` : ''}
                                </p>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <p className="font-semibold text-[#071F49]">{emp.job_title}</p>
                            <p className="text-[11px] text-slate-400">
                              {emp.department}
                              {emp.store_name ? ` · ${emp.store_name}` : ''}
                            </p>
                          </td>
                          <td className="py-3 px-4">
                            <p className="font-semibold text-slate-700">{CONTRACT_LABELS[emp.contract_type]}</p>
                            <p className="text-[11px] text-slate-400">Depuis {formatDate(emp.hire_date)}</p>
                          </td>
                          <td className="py-3 px-4 font-bold text-[#071F49] tabular-nums">
                            {formatCurrency(emp.base_salary, currency, locale)}
                            <span className="block text-[10px] font-normal text-slate-400">
                              {PAY_FREQUENCY_LABELS[emp.pay_frequency]}
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            <span className={`px-2 py-0.5 rounded-md font-bold ${statusMeta.badge}`}>
                              {statusMeta.label}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap space-x-2.5">
                            <button
                              type="button"
                              onClick={() => setBadgeEmp(emp)}
                              className="inline-flex items-center gap-1 text-xs font-bold text-[#071F49] hover:text-[#0875F9]"
                              title="Afficher et imprimer le badge professionnel"
                            >
                              <IdCard className="w-3.5 h-3.5 text-[#0875F9]" /> Badge
                            </button>
                            <button
                              type="button"
                              onClick={() => setDetailEmp(emp)}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-[#0875F9]"
                              title="Voir la fiche détaillée"
                            >
                              <Eye className="w-3.5 h-3.5" /> Fiche
                            </button>
                            {canManageHr && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openEditEmployeeModal(emp)}
                                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#0875F9] hover:underline"
                                >
                                  <Pencil className="w-3.5 h-3.5" /> Modifier
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setDeleteEmpTarget(emp)}
                                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#EF4444] hover:underline"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: ATTENDANCE */}
      {tab === 'attendance' && (
        <div className="space-y-3.5">
          <div className="bg-white rounded-2xl border border-slate-200/80 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <label className="text-xs font-bold text-[#071F49]">Date du pointage :</label>
              <input
                type="date"
                value={attendanceDate}
                onChange={(e) => setAttendanceDate(e.target.value)}
                className="rounded-xl border border-slate-300 px-3 py-1.5 text-xs font-semibold"
              />
            </div>

            {canManageHr && employees.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setAttForm({
                    employee_id: employees[0]?.id || '',
                    attendance_date: attendanceDate,
                    status: 'present',
                    check_in: '08:00',
                    check_out: '17:00',
                    notes: '',
                  });
                  setAttModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
              >
                <Clock className="w-3.5 h-3.5" /> Pointage horaire personnalisé
              </button>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                  <tr>
                    <th className="py-3 px-4">Employé</th>
                    <th className="py-3 px-4">Statut du {formatDate(attendanceDate)}</th>
                    <th className="py-3 px-4">Horaires</th>
                    <th className="py-3 px-4 text-right">Pointage rapide</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {employees.filter((e) => e.status !== 'terminated').length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-12 text-center text-slate-400">
                        Ajoutez d&apos;abord des employés dans l&apos;onglet « Employés ».
                      </td>
                    </tr>
                  ) : (
                    employees
                      .filter((e) => e.status !== 'terminated')
                      .sort((a, b) => a.full_name.localeCompare(b.full_name))
                      .map((emp) => {
                        const att = attendancesForDate.get(emp.id);
                        return (
                          <tr key={emp.id} className="hover:bg-slate-50/70">
                            <td className="py-3 px-4">
                              <p className="font-bold text-[#071F49]">{emp.full_name}</p>
                              <p className="text-[11px] text-slate-400">
                                {emp.employee_code} · {emp.job_title}
                              </p>
                            </td>
                            <td className="py-3 px-4">
                              {att ? (
                                <span
                                  className={`px-2.5 py-1 rounded-md border font-bold ${ATTENDANCE_META[att.status].badge}`}
                                >
                                  {ATTENDANCE_META[att.status].label}
                                </span>
                              ) : (
                                <span className="text-slate-400 italic">Non pointé</span>
                              )}
                            </td>
                            <td className="py-3 px-4 text-slate-600 tabular-nums">
                              {att?.check_in ? (
                                <>
                                  {att.check_in} – {att.check_out || '—'}
                                  {typeof att.hours_worked === 'number' && (
                                    <span className="ml-2 text-[11px] font-bold text-[#0875F9]">
                                      ({att.hours_worked} h)
                                    </span>
                                  )}
                                </>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex flex-wrap justify-end gap-1.5">
                                {(['present', 'late', 'absent', 'leave'] as AttendanceStatus[]).map((st) => (
                                  <button
                                    key={st}
                                    type="button"
                                    disabled={!canManageHr}
                                    onClick={() => handleQuickAttendance(emp, st)}
                                    className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold transition-colors ${
                                      att?.status === st
                                        ? ATTENDANCE_META[st].badge
                                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                                    }`}
                                  >
                                    {ATTENDANCE_META[st].label}
                                  </button>
                                ))}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: LEAVES */}
      {tab === 'leaves' && (
        <div className="space-y-3.5">
          <div className="flex justify-between items-center bg-white rounded-2xl border border-slate-200/80 p-4">
            <p className="text-xs text-slate-600 font-medium">
              Enregistrez et validez les demandes de congés ou d&apos;absences du personnel.
            </p>
            {canManageHr && employees.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setLeaveFormError(null);
                  setLeaveForm({
                    employee_id: employees[0]?.id || '',
                    leave_type: 'annual',
                    start_date: todayIsoDate(),
                    end_date: todayIsoDate(),
                    reason: '',
                  });
                  setLeaveModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
              >
                <CalendarOff className="w-3.5 h-3.5" /> Nouvelle demande
              </button>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                  <tr>
                    <th className="py-3 px-4">Employé</th>
                    <th className="py-3 px-4">Type</th>
                    <th className="py-3 px-4">Période</th>
                    <th className="py-3 px-4">Durée</th>
                    <th className="py-3 px-4">Statut</th>
                    <th className="py-3 px-4 text-right">Décision</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {leaves.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-12 text-center text-slate-400">
                        Aucune demande de congé enregistrée.
                      </td>
                    </tr>
                  ) : (
                    [...leaves]
                      .sort((a, b) => b.created_at.localeCompare(a.created_at))
                      .map((lv) => (
                        <tr key={lv.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4">
                            <p className="font-bold text-[#071F49]">{lv.employee_name}</p>
                            {lv.reason && <p className="text-[11px] text-slate-400 truncate max-w-xs">{lv.reason}</p>}
                          </td>
                          <td className="py-3 px-4 font-semibold text-slate-700">
                            {LEAVE_TYPE_LABELS[lv.leave_type]}
                          </td>
                          <td className="py-3 px-4 text-slate-600 tabular-nums">
                            {formatDate(lv.start_date)} → {formatDate(lv.end_date)}
                          </td>
                          <td className="py-3 px-4 font-bold text-[#071F49] tabular-nums">
                            {lv.days_count} jour(s)
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`px-2 py-0.5 rounded-md font-bold ${
                                lv.status === 'approved'
                                  ? 'bg-emerald-50 text-[#10B981]'
                                  : lv.status === 'rejected'
                                    ? 'bg-red-50 text-[#EF4444]'
                                    : 'bg-amber-50 text-amber-700'
                              }`}
                            >
                              {lv.status === 'approved'
                                ? 'Approuvé'
                                : lv.status === 'rejected'
                                  ? 'Refusé'
                                  : 'En attente'}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                            {lv.status === 'pending' && canManageHr ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleLeaveDecision(lv, 'approved')}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-[#10B981] font-bold hover:bg-emerald-100"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" /> Approuver
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleLeaveDecision(lv, 'rejected')}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-50 text-[#EF4444] font-bold hover:bg-red-100"
                                >
                                  <XCircle className="w-3.5 h-3.5" /> Refuser
                                </button>
                              </>
                            ) : (
                              <span className="text-[11px] text-slate-400">
                                {lv.approved_by ? `Par ${lv.approved_by}` : '—'}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: PAYROLL */}
      {tab === 'payroll' && (
        <div className="space-y-3.5">
          <div className="bg-white rounded-2xl border border-slate-200/80 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <label className="text-xs font-bold text-[#071F49]">Période de paie :</label>
              <input
                type="month"
                value={payrollPeriod}
                onChange={(e) => setPayrollPeriod(e.target.value)}
                className="rounded-xl border border-slate-300 px-3 py-1.5 text-xs font-semibold"
              />
            </div>

            {canManageHr && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleGenerateBulkPayroll}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                >
                  <Banknote className="w-3.5 h-3.5" /> Générer la paie du mois
                </button>
                {employees.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const first = employees[0];
                      setPayrollFormError(null);
                      setPayrollForm({
                        employee_id: first.id,
                        period_month: payrollPeriod,
                        base_salary: String(first.base_salary),
                        bonuses: '0',
                        deductions: '0',
                        payment_method: 'cash',
                        notes: '',
                      });
                      setPayrollModalOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
                  >
                    + Bulletin individuel
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                  <tr>
                    <th className="py-3 px-4">Bulletin</th>
                    <th className="py-3 px-4">Employé</th>
                    <th className="py-3 px-4 text-right">Base</th>
                    <th className="py-3 px-4 text-right">Primes</th>
                    <th className="py-3 px-4 text-right">Retenues</th>
                    <th className="py-3 px-4 text-right">Net à payer</th>
                    <th className="py-3 px-4">Statut</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {payrollsForPeriod.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-12 text-center text-slate-400">
                        Aucun bulletin pour {payrollPeriod}. Cliquez sur « Générer la paie du mois ».
                      </td>
                    </tr>
                  ) : (
                    payrollsForPeriod.map((pr) => (
                      <tr key={pr.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-mono font-bold text-[#071F49]">
                          {pr.payroll_number}
                        </td>
                        <td className="py-3 px-4">
                          <p className="font-bold text-[#071F49]">{pr.employee_name}</p>
                          <p className="text-[11px] text-slate-400">{pr.job_title || '—'}</p>
                        </td>
                        <td className="py-3 px-4 text-right tabular-nums">
                          {formatCurrency(pr.base_salary, currency, locale)}
                        </td>
                        <td className="py-3 px-4 text-right text-[#10B981] tabular-nums">
                          +{formatCurrency(pr.bonuses, currency, locale)}
                        </td>
                        <td className="py-3 px-4 text-right text-[#EF4444] tabular-nums">
                          -{formatCurrency(pr.deductions, currency, locale)}
                        </td>
                        <td className="py-3 px-4 text-right font-extrabold text-[#071F49] tabular-nums">
                          {formatCurrency(pr.net_salary, currency, locale)}
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`px-2 py-0.5 rounded-md font-bold ${
                              pr.status === 'paid'
                                ? 'bg-emerald-50 text-[#10B981]'
                                : 'bg-amber-50 text-amber-700'
                            }`}
                          >
                            {pr.status === 'paid' ? 'Payé' : 'Brouillon'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                          {pr.status === 'draft' && canManageHr && (
                            <button
                              type="button"
                              onClick={() => {
                                setLogExpenseOnPay(true);
                                setPayConfirmTarget(pr);
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-[#10B981] font-bold hover:bg-emerald-100"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" /> Payer
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handlePrintPayslip(pr)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 text-[#071F49] font-bold hover:bg-slate-50"
                          >
                            <Printer className="w-3.5 h-3.5 text-[#0875F9]" /> Bulletin
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Create / Edit Employee */}
      <Modal
        isOpen={empModalOpen}
        onClose={() => setEmpModalOpen(false)}
        title={editingEmpId ? 'Modifier le dossier employé' : 'Ajouter un nouvel employé'}
        subtitle="Centralisez les informations contractuelles, salariales et de contact."
        size="lg"
        closeOnBackdrop={false}
      >
        <form noValidate onSubmit={handleSaveEmployee} className="space-y-4">
          <div className="flex items-center gap-3.5 p-3 rounded-xl bg-slate-50 border border-slate-200">
            <div className="w-14 h-14 rounded-full bg-white border border-slate-200 overflow-hidden flex items-center justify-center shrink-0">
              {empForm.avatar_url ? (
                <img src={empForm.avatar_url} alt={empForm.full_name || 'Employé'} className="w-full h-full object-cover" />
              ) : (
                <span className="text-sm font-bold text-[#0875F9]">
                  {(empForm.full_name || 'RH').slice(0, 2).toUpperCase()}
                </span>
              )}
            </div>
            <div className="flex-1 min-w-0 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#071F49]">Photo de profil</span>
                <div className="flex bg-white p-0.5 rounded-md border border-slate-200 text-[10px] font-bold">
                  <button
                    type="button"
                    onClick={() => setEmpAvatarMode('file')}
                    className={`px-2 py-0.5 rounded ${empAvatarMode === 'file' ? 'bg-[#0875F9] text-white' : 'text-slate-500'}`}
                  >
                    Fichier
                  </button>
                  <button
                    type="button"
                    onClick={() => setEmpAvatarMode('url')}
                    className={`px-2 py-0.5 rounded ${empAvatarMode === 'url' ? 'bg-[#0875F9] text-white' : 'text-slate-500'}`}
                  >
                    Lien URL
                  </button>
                </div>
              </div>
              {empAvatarMode === 'file' ? (
                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-[#071F49] cursor-pointer hover:border-[#0875F9]">
                    <ImagePlus className="w-3.5 h-3.5 text-[#0875F9]" />
                    Choisir une photo
                    <input
                      type="file"
                      accept="image/*"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        try {
                          const dataUrl = await compressImageFileToDataUrl(file, {
                            maxDim: 256,
                            preferPng: false,
                          });
                          setEmpForm((prev) => ({ ...prev, avatar_url: dataUrl }));
                        } catch (err) {
                          showToast('Erreur image', err instanceof Error ? err.message : 'Image invalide', 'error');
                        }
                      }}
                      className="hidden"
                    />
                  </label>
                  {empForm.avatar_url && (
                    <button
                      type="button"
                      onClick={() => setEmpForm((prev) => ({ ...prev, avatar_url: '' }))}
                      className="p-1.5 rounded-lg border border-red-200 text-[#EF4444] hover:bg-red-50"
                      title="Retirer la photo"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ) : (
                <input
                  type="url"
                  placeholder="https://.../photo.jpg"
                  value={empForm.avatar_url.startsWith('data:') ? '' : empForm.avatar_url}
                  onChange={(e) => setEmpForm((prev) => ({ ...prev, avatar_url: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Matricule <RequiredMark />
              </label>
              <input
                type="text"
                required
                value={empForm.employee_code}
                onChange={(e) => setEmpForm((prev) => ({ ...prev, employee_code: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono uppercase"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Nom complet <RequiredMark />
              </label>
              <input
                type="text"
                required
                placeholder="Ex : Jean-Marc Pierre"
                value={empForm.full_name}
                onChange={(e) => {
                  const fullName = e.target.value;
                  setEmpForm((prev) => ({
                    ...prev,
                    full_name: fullName,
                    ...(!employeeEmailManuallyEdited
                      ? {
                          email: generateEmployeeLoginEmail(
                            activeTenant?.name || '',
                            fullName,
                            employees
                              .filter((employee) => employee.id !== editingEmpId)
                              .map((employee) => employee.email || '')
                          ),
                        }
                      : {}),
                  }));
                }}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Poste / Fonction <RequiredMark />
              </label>
              <input
                type="text"
                required
                placeholder="Ex : Caissier principal"
                value={empForm.job_title}
                onChange={(e) => setEmpForm((prev) => ({ ...prev, job_title: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Département</label>
              <select
                value={empForm.department}
                onChange={(e) => setEmpForm((prev) => ({ ...prev, department: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {DEPARTMENTS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Statut</label>
              <select
                value={empForm.status}
                onChange={(e) => setEmpForm((prev) => ({ ...prev, status: e.target.value as EmployeeStatus }))}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {Object.entries(EMPLOYEE_STATUS_META).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Type de contrat</label>
              <select
                value={empForm.contract_type}
                onChange={(e) =>
                  setEmpForm((prev) => ({ ...prev, contract_type: e.target.value as EmployeeContractType }))
                }
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {Object.entries(CONTRACT_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Date d&apos;embauche <RequiredMark />
              </label>
              <input
                type="date"
                required
                value={empForm.hire_date}
                onChange={(e) => setEmpForm((prev) => ({ ...prev, hire_date: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Magasin affecté</label>
              <div className="flex items-center gap-2">
                <select
                  value={empForm.store_id}
                  onChange={(e) => setEmpForm((prev) => ({ ...prev, store_id: e.target.value }))}
                  className="flex-1 min-w-0 rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  <option value="">Tous / Siège</option>
                  {stores.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </select>
                <QuickAddFkButton
                  onClick={() => setQuickStoreOpen(true)}
                  title="Créer un nouveau magasin sans fermer la fiche employé"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Salaire de base ({currency}) <RequiredMark />
              </label>
              <input
                type="number"
                required
                min="0"
                step="0.01"
                value={empForm.base_salary}
                onChange={(e) => setEmpForm((prev) => ({ ...prev, base_salary: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Fréquence paie</label>
              <select
                value={empForm.pay_frequency}
                onChange={(e) =>
                  setEmpForm((prev) => ({ ...prev, pay_frequency: e.target.value as EmployeePayFrequency }))
                }
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {Object.entries(PAY_FREQUENCY_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Compte POS_TECH lié (optionnel)
              </label>
              <select
                value={empForm.linked_user_id}
                onChange={(e) => setEmpForm((prev) => ({ ...prev, linked_user_id: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                <option value="">Aucun compte lié</option>
                {tenantUsers.map((tu) => {
                  const prof = profiles.find((p) => p.id === tu.user_id);
                  if (!prof) return null;
                  return (
                    <option key={prof.id} value={prof.id}>
                      {prof.full_name} ({prof.email})
                    </option>
                  );
                })}
              </select>
              <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
                L&apos;employé se connecte avec les identifiants de ce compte POS_TECH.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                E-mail de connexion <RequiredMark />
              </label>
              <input
                type="email"
                required
                placeholder="entreprise.employe@gmail.com"
                value={empForm.email}
                onChange={(e) => {
                  setEmployeeEmailManuallyEdited(true);
                  setEmpForm((prev) => ({ ...prev, email: e.target.value }));
                }}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
              <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
                Généré avec le nom de l&apos;entreprise et de l&apos;employé. Cette adresse n&apos;ouvre pas une boîte Gmail :
                créez aussi le compte POS_TECH avec cette adresse, puis liez-le ci-dessus.
              </p>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 mb-1">Téléphone</label>
              <PhoneInput
                value={empForm.phone}
                onChange={(val) => setEmpForm((prev) => ({ ...prev, phone: val }))}
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Contact d&apos;urgence</label>
              <input
                type="text"
                placeholder="Nom du contact"
                value={empForm.emergency_contact_name}
                onChange={(e) =>
                  setEmpForm((prev) => ({ ...prev, emergency_contact_name: e.target.value }))
                }
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 mb-1">Téléphone urgence</label>
              <PhoneInput
                value={empForm.emergency_contact_phone}
                onChange={(val) =>
                  setEmpForm((prev) => ({ ...prev, emergency_contact_phone: val }))
                }
              />
            </div>

            <div className="sm:col-span-3">
              <label className="block text-xs font-semibold text-slate-600 mb-1">Notes RH</label>
              <textarea
                rows={2}
                value={empForm.notes}
                onChange={(e) => setEmpForm((prev) => ({ ...prev, notes: e.target.value }))}
                placeholder="Compétences, numéro d'identité, observations..."
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          {empFormError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {empFormError}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setEmpModalOpen(false)}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold hover:bg-[#0662D4]"
            >
              {editingEmpId ? 'Enregistrer les modifications' : "Créer la fiche employé"}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Employee Detail */}
      <Modal
        isOpen={Boolean(detailEmp)}
        onClose={() => setDetailEmp(null)}
        title={detailEmp?.full_name || 'Dossier employé'}
        subtitle={detailEmp ? `${detailEmp.employee_code} · ${detailEmp.job_title}` : undefined}
        size="md"
      >
        {detailEmp && (
          <div className="space-y-4 text-xs">
            <div className="flex items-center gap-3.5 p-3.5 rounded-2xl bg-slate-50 border border-slate-200">
              {detailEmp.avatar_url ? (
                <img
                  src={detailEmp.avatar_url}
                  alt={detailEmp.full_name}
                  className="w-14 h-14 rounded-full object-cover border border-slate-200 shrink-0"
                />
              ) : (
                <div className="w-14 h-14 rounded-full bg-[#0875F9]/15 text-[#0875F9] font-extrabold text-base flex items-center justify-center shrink-0">
                  {detailEmp.full_name.slice(0, 2).toUpperCase()}
                </div>
              )}
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-extrabold text-[#071F49]">{detailEmp.full_name}</span>
                  <span className={`px-2 py-0.5 rounded-md font-bold ${EMPLOYEE_STATUS_META[detailEmp.status].badge}`}>
                    {EMPLOYEE_STATUS_META[detailEmp.status].label}
                  </span>
                </div>
                <p className="text-slate-600 flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-[#0875F9]" />
                  {detailEmp.department} · {CONTRACT_LABELS[detailEmp.contract_type]}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="p-3 rounded-xl border border-slate-200 bg-white">
                <p className="text-[11px] text-slate-400 font-semibold">Salaire de base</p>
                <p className="text-sm font-extrabold text-[#071F49] mt-0.5">
                  {formatCurrency(detailEmp.base_salary, currency, locale)} ({PAY_FREQUENCY_LABELS[detailEmp.pay_frequency]})
                </p>
              </div>
              <div className="p-3 rounded-xl border border-slate-200 bg-white">
                <p className="text-[11px] text-slate-400 font-semibold">Date d&apos;embauche</p>
                <p className="text-sm font-extrabold text-[#071F49] mt-0.5">
                  {formatDate(detailEmp.hire_date)}
                </p>
              </div>
              <div className="p-3 rounded-xl border border-slate-200 bg-white">
                <p className="text-[11px] text-slate-400 font-semibold flex items-center gap-1">
                  <Phone className="w-3 h-3" /> Téléphone
                </p>
                <p className="font-bold text-[#071F49] mt-0.5">{detailEmp.phone || '—'}</p>
              </div>
              <div className="p-3 rounded-xl border border-slate-200 bg-white">
                <p className="text-[11px] text-slate-400 font-semibold flex items-center gap-1">
                  <Mail className="w-3 h-3" /> Email
                </p>
                <p className="font-bold text-[#071F49] mt-0.5 truncate">{detailEmp.email || '—'}</p>
              </div>
            </div>

            {(detailEmp.emergency_contact_name || detailEmp.emergency_contact_phone) && (
              <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200">
                <p className="font-bold text-amber-800">Contact d&apos;urgence</p>
                <p className="text-amber-700 mt-0.5">
                  {detailEmp.emergency_contact_name || '—'} · {detailEmp.emergency_contact_phone || '—'}
                </p>
              </div>
            )}

            {detailEmp.notes && (
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <p className="font-bold text-slate-700">Notes RH</p>
                <p className="text-slate-600 mt-0.5 whitespace-pre-wrap">{detailEmp.notes}</p>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  const target = detailEmp;
                  setDetailEmp(null);
                  setBadgeEmp(target);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold"
              >
                <IdCard className="w-4 h-4" /> Voir &amp; Imprimer le Badge Pro
              </button>
            </div>
          </div>
        )}
      </Modal>

      <EmployeeBadgeModal
        employee={badgeEmp}
        tenant={activeTenant || null}
        onClose={() => setBadgeEmp(null)}
      />

      {/* Modal: Custom Attendance */}
      <Modal
        isOpen={attModalOpen}
        onClose={() => setAttModalOpen(false)}
        title="Pointage horaire personnalisé"
        size="sm"
      >
        <form noValidate onSubmit={handleSaveCustomAttendance} className="space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Employé <RequiredMark />
            </label>
            <div className="flex items-center gap-2">
              <select
                required
                value={attForm.employee_id}
                onChange={(e) => setAttForm((prev) => ({ ...prev, employee_id: e.target.value }))}
                className="flex-1 min-w-0 rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {employees
                  .filter((e) => e.status !== 'terminated')
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.full_name} ({e.employee_code})
                    </option>
                  ))}
              </select>
              <QuickAddFkButton
                onClick={() => setQuickEmployeeTarget('att')}
                title="Créer un nouvel employé sans fermer ce pointage"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Date <RequiredMark />
              </label>
              <input
                type="date"
                required
                value={attForm.attendance_date}
                onChange={(e) => setAttForm((prev) => ({ ...prev, attendance_date: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Statut</label>
              <select
                value={attForm.status}
                onChange={(e) => setAttForm((prev) => ({ ...prev, status: e.target.value as AttendanceStatus }))}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {Object.entries(ATTENDANCE_META).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {(attForm.status === 'present' || attForm.status === 'late') && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Arrivée</label>
                <input
                  type="time"
                  value={attForm.check_in}
                  onChange={(e) => setAttForm((prev) => ({ ...prev, check_in: e.target.value }))}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Départ</label>
                <input
                  type="time"
                  value={attForm.check_out}
                  onChange={(e) => setAttForm((prev) => ({ ...prev, check_out: e.target.value }))}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Notes</label>
            <input
              type="text"
              value={attForm.notes}
              onChange={(e) => setAttForm((prev) => ({ ...prev, notes: e.target.value }))}
              placeholder="Retard justifié, heures supplémentaires..."
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setAttModalOpen(false)}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button type="submit" className="px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold">
              Enregistrer
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: New Leave Request */}
      <Modal
        isOpen={leaveModalOpen}
        onClose={() => setLeaveModalOpen(false)}
        title="Nouvelle demande de congé"
        size="sm"
      >
        <form noValidate onSubmit={handleSaveLeave} className="space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Employé <RequiredMark />
            </label>
            <div className="flex items-center gap-2">
              <select
                required
                value={leaveForm.employee_id}
                onChange={(e) => setLeaveForm((prev) => ({ ...prev, employee_id: e.target.value }))}
                className="flex-1 min-w-0 rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {employees
                  .filter((e) => e.status !== 'terminated')
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.full_name} ({e.employee_code})
                    </option>
                  ))}
              </select>
              <QuickAddFkButton
                onClick={() => setQuickEmployeeTarget('leave')}
                title="Créer un nouvel employé sans fermer cette demande"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Type de congé</label>
            <select
              value={leaveForm.leave_type}
              onChange={(e) => setLeaveForm((prev) => ({ ...prev, leave_type: e.target.value as LeaveType }))}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
            >
              {Object.entries(LEAVE_TYPE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Début <RequiredMark />
              </label>
              <input
                type="date"
                required
                value={leaveForm.start_date}
                onChange={(e) => setLeaveForm((prev) => ({ ...prev, start_date: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Fin <RequiredMark />
              </label>
              <input
                type="date"
                required
                value={leaveForm.end_date}
                onChange={(e) => setLeaveForm((prev) => ({ ...prev, end_date: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>
          <p className="text-xs font-bold text-[#0875F9]">
            Durée calculée : {computeDaysInclusive(leaveForm.start_date, leaveForm.end_date)} jour(s)
          </p>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Motif</label>
            <textarea
              rows={2}
              value={leaveForm.reason}
              onChange={(e) => setLeaveForm((prev) => ({ ...prev, reason: e.target.value }))}
              placeholder="Raison de la demande..."
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          {leaveFormError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {leaveFormError}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setLeaveModalOpen(false)}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button type="submit" className="px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold">
              Soumettre
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Single Payroll Entry */}
      <Modal
        isOpen={payrollModalOpen}
        onClose={() => setPayrollModalOpen(false)}
        title="Créer un bulletin de paie individuel"
        size="sm"
      >
        <form noValidate onSubmit={handleSaveSinglePayroll} className="space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Employé <RequiredMark />
            </label>
            <div className="flex items-center gap-2">
              <select
                required
                value={payrollForm.employee_id}
                onChange={(e) => {
                  const emp = employees.find((item) => item.id === e.target.value);
                  setPayrollForm((prev) => ({
                    ...prev,
                    employee_id: e.target.value,
                    base_salary: emp ? String(emp.base_salary) : prev.base_salary,
                  }));
                }}
                className="flex-1 min-w-0 rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {employees
                  .filter((e) => e.status !== 'terminated')
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.full_name} ({e.employee_code})
                    </option>
                  ))}
              </select>
              <QuickAddFkButton
                onClick={() => setQuickEmployeeTarget('payroll')}
                title="Créer un nouvel employé sans fermer le bulletin"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Période <RequiredMark />
              </label>
              <input
                type="month"
                required
                value={payrollForm.period_month}
                onChange={(e) => setPayrollForm((prev) => ({ ...prev, period_month: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Paiement</label>
              <select
                value={payrollForm.payment_method}
                onChange={(e) =>
                  setPayrollForm((prev) => ({ ...prev, payment_method: e.target.value as PayrollPaymentMethod }))
                }
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {Object.entries(PAY_METHOD_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Base</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={payrollForm.base_salary}
                onChange={(e) => setPayrollForm((prev) => ({ ...prev, base_salary: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Primes (+)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={payrollForm.bonuses}
                onChange={(e) => setPayrollForm((prev) => ({ ...prev, bonuses: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Retenues (-)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={payrollForm.deductions}
                onChange={(e) => setPayrollForm((prev) => ({ ...prev, deductions: e.target.value }))}
                className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-sm"
              />
            </div>
          </div>
          <div className="p-2.5 rounded-xl bg-blue-50 border border-blue-200 flex justify-between items-center text-xs font-bold text-[#071F49]">
            <span>Net à payer :</span>
            <span className="text-[#0875F9] text-sm">
              {formatCurrency(
                Math.max(
                  0,
                  (Number(payrollForm.base_salary) || 0) +
                    (Number(payrollForm.bonuses) || 0) -
                    (Number(payrollForm.deductions) || 0)
                ),
                currency,
                locale
              )}
            </span>
          </div>
          {payrollFormError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {payrollFormError}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setPayrollModalOpen(false)}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Annuler
            </button>
            <button type="submit" className="px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold">
              Enregistrer le bulletin
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Confirm Payroll Payment */}
      <Modal
        isOpen={Boolean(payConfirmTarget)}
        onClose={() => setPayConfirmTarget(null)}
        title="Confirmer le paiement du salaire"
        size="sm"
      >
        {payConfirmTarget && (
          <div className="space-y-4 text-xs">
            <p className="text-slate-600">
              Marquer le bulletin <strong>{payConfirmTarget.payroll_number}</strong> de{' '}
              <strong>{payConfirmTarget.employee_name}</strong> comme payé (
              <strong className="text-[#0875F9]">
                {formatCurrency(payConfirmTarget.net_salary, currency, locale)}
              </strong>
              ) ?
            </p>
            <label className="flex items-center gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={logExpenseOnPay}
                onChange={(e) => setLogExpenseOnPay(e.target.checked)}
                className="rounded border-slate-300 text-[#0875F9]"
              />
              <span className="font-semibold text-[#071F49]">
                Enregistrer automatiquement en dépense dans la Trésorerie (« Salaires &amp; RH »)
              </span>
            </label>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setPayConfirmTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 font-semibold"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={handleMarkPayrollPaid}
                className="px-4 py-2 rounded-xl bg-emerald-600 text-white font-bold hover:bg-emerald-700"
              >
                Confirmer le paiement
              </button>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmModal
        isOpen={Boolean(deleteEmpTarget)}
        onClose={() => setDeleteEmpTarget(null)}
        onConfirm={handleDeleteEmployee}
        title="Supprimer ce dossier employé ?"
        message={`Souhaitez-vous supprimer définitivement ${deleteEmpTarget?.full_name || 'cet employé'} ainsi que ses pointages, congés et bulletins ?`}
        confirmLabel="Supprimer définitivement"
        severity="danger"
      />

      <QuickStoreModal
        isOpen={quickStoreOpen}
        onClose={() => setQuickStoreOpen(false)}
        onCreated={(store) => setEmpForm((prev) => ({ ...prev, store_id: store.id }))}
      />

      <QuickEmployeeModal
        isOpen={quickEmployeeTarget !== null}
        onClose={() => setQuickEmployeeTarget(null)}
        onCreated={(emp) => {
          if (quickEmployeeTarget === 'att') {
            setAttForm((prev) => ({ ...prev, employee_id: emp.id }));
          } else if (quickEmployeeTarget === 'leave') {
            setLeaveForm((prev) => ({ ...prev, employee_id: emp.id }));
          } else if (quickEmployeeTarget === 'payroll') {
            setPayrollForm((prev) => ({
              ...prev,
              employee_id: emp.id,
              base_salary: String(emp.base_salary),
            }));
          }
          setQuickEmployeeTarget(null);
        }}
      />
    </div>
  );
};

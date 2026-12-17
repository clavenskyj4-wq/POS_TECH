-- POS_TECH — Migration 023 :
-- Module Ressources Humaines (RH) :
-- Employés, Présences & Pointages, Congés & Absences, Paie & Salaires
-- + Permission RBAC 'hr.manage'

-- ============================================================
-- 1. PERMISSION RBAC 'hr.manage' & ATTRIBUTION PAR DÉFAUT
-- ============================================================
INSERT INTO public.permissions (code, module, description)
VALUES (
  'hr.manage',
  'Ressources Humaines',
  'Gérer les employés, présences, congés et fiches de paie'
)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.code = 'hr.manage'
WHERE r.code IN ('super_admin', 'tenant_admin', 'manager')
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- ============================================================
-- 2. TABLE DES EMPLOYÉS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.employees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  employee_code TEXT NOT NULL,
  full_name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  avatar_url TEXT,
  job_title TEXT NOT NULL,
  department TEXT NOT NULL DEFAULT 'Vente & Caisse',
  contract_type TEXT NOT NULL DEFAULT 'cdi'
    CHECK (contract_type IN ('cdi', 'cdd', 'part_time', 'daily', 'intern')),
  hire_date DATE NOT NULL DEFAULT CURRENT_DATE,
  base_salary NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (base_salary >= 0),
  pay_frequency TEXT NOT NULL DEFAULT 'monthly'
    CHECK (pay_frequency IN ('monthly', 'biweekly', 'weekly', 'daily')),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'on_leave', 'suspended', 'terminated')),
  store_id UUID REFERENCES public.stores(id) ON DELETE SET NULL,
  store_name TEXT,
  linked_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  emergency_contact_name TEXT,
  emergency_contact_phone TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, employee_code)
);

CREATE INDEX IF NOT EXISTS idx_employees_tenant_status
  ON public.employees(tenant_id, status);

CREATE INDEX IF NOT EXISTS idx_employees_tenant_dept
  ON public.employees(tenant_id, department);

-- ============================================================
-- 3. TABLE DES PRÉSENCES & POINTAGES
-- ============================================================
CREATE TABLE IF NOT EXISTS public.employee_attendances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  employee_name TEXT NOT NULL,
  attendance_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'present'
    CHECK (status IN ('present', 'late', 'absent', 'leave')),
  check_in TEXT,
  check_out TEXT,
  hours_worked NUMERIC(6,2),
  notes TEXT,
  recorded_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, employee_id, attendance_date)
);

CREATE INDEX IF NOT EXISTS idx_employee_attendances_tenant_date
  ON public.employee_attendances(tenant_id, attendance_date DESC);

-- ============================================================
-- 4. TABLE DES CONGÉS & ABSENCES
-- ============================================================
CREATE TABLE IF NOT EXISTS public.employee_leaves (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  employee_name TEXT NOT NULL,
  leave_type TEXT NOT NULL DEFAULT 'annual'
    CHECK (leave_type IN ('annual', 'sick', 'personal', 'maternity', 'unpaid')),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  days_count INTEGER NOT NULL DEFAULT 1 CHECK (days_count >= 1),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  reason TEXT,
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_employee_leaves_tenant_status
  ON public.employee_leaves(tenant_id, status, start_date DESC);

-- ============================================================
-- 5. TABLE DE PAIE & SALAIRES
-- ============================================================
CREATE TABLE IF NOT EXISTS public.employee_payrolls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  payroll_number TEXT NOT NULL,
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  employee_name TEXT NOT NULL,
  job_title TEXT,
  period_month TEXT NOT NULL,
  base_salary NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (base_salary >= 0),
  bonuses NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (bonuses >= 0),
  deductions NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (deductions >= 0),
  net_salary NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (net_salary >= 0),
  payment_method TEXT NOT NULL DEFAULT 'cash'
    CHECK (payment_method IN ('cash', 'card', 'mobile_money', 'bank_transfer')),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'paid')),
  paid_at TIMESTAMPTZ,
  expense_id UUID,
  notes TEXT,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, payroll_number)
);

CREATE INDEX IF NOT EXISTS idx_employee_payrolls_tenant_period
  ON public.employee_payrolls(tenant_id, period_month DESC, status);

-- ============================================================
-- 6. ROW LEVEL SECURITY (ISOLATION MULTI-TENANT) & DROITS
-- ============================================================
ALTER TABLE public.employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_attendances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_leaves ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_payrolls ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS employees_select ON public.employees;
CREATE POLICY employees_select ON public.employees
  FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS employees_write ON public.employees;
CREATE POLICY employees_write ON public.employees
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'hr.manage') OR
      public.has_tenant_permission(tenant_id, 'users.manage')
    ))
    OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'hr.manage') OR
      public.has_tenant_permission(tenant_id, 'users.manage')
    ))
    OR public.is_super_admin()
  );

DROP POLICY IF EXISTS employee_attendances_select ON public.employee_attendances;
CREATE POLICY employee_attendances_select ON public.employee_attendances
  FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS employee_attendances_write ON public.employee_attendances;
CREATE POLICY employee_attendances_write ON public.employee_attendances
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'hr.manage') OR
      public.has_tenant_permission(tenant_id, 'users.manage')
    ))
    OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'hr.manage') OR
      public.has_tenant_permission(tenant_id, 'users.manage')
    ))
    OR public.is_super_admin()
  );

DROP POLICY IF EXISTS employee_leaves_select ON public.employee_leaves;
CREATE POLICY employee_leaves_select ON public.employee_leaves
  FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS employee_leaves_write ON public.employee_leaves;
CREATE POLICY employee_leaves_write ON public.employee_leaves
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'hr.manage') OR
      public.has_tenant_permission(tenant_id, 'users.manage')
    ))
    OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'hr.manage') OR
      public.has_tenant_permission(tenant_id, 'users.manage')
    ))
    OR public.is_super_admin()
  );

DROP POLICY IF EXISTS employee_payrolls_select ON public.employee_payrolls;
CREATE POLICY employee_payrolls_select ON public.employee_payrolls
  FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS employee_payrolls_write ON public.employee_payrolls;
CREATE POLICY employee_payrolls_write ON public.employee_payrolls
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'hr.manage') OR
      public.has_tenant_permission(tenant_id, 'users.manage')
    ))
    OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'hr.manage') OR
      public.has_tenant_permission(tenant_id, 'users.manage')
    ))
    OR public.is_super_admin()
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.employees,
  public.employee_attendances,
  public.employee_leaves,
  public.employee_payrolls
TO authenticated;

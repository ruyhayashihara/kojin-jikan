import { LOCALE_STORAGE_KEY, escapeHtml } from '../auth-utils.js';

export const AUTH_LOCALES = ['pt', 'jp', 'en', 'es'];

export const AUTH_LOCALE_META = {
  pt: { code: 'PT', label: 'Português', htmlLang: 'pt-BR', intl: 'pt-BR' },
  jp: { code: 'JP', label: '日本語', htmlLang: 'ja', intl: 'ja-JP' },
  en: { code: 'EN', label: 'English', htmlLang: 'en', intl: 'en-US' },
  es: { code: 'ES', label: 'Español', htmlLang: 'es', intl: 'es-ES' },
};

export const AUTH_I18N = {
  pt: {
    brand: 'マイ個人',
    jstLabel: 'JST',
    langAriaLabel: 'Idioma',
    switchToLight: 'Ativar modo claro',
    switchToDark: 'Ativar modo escuro',
    roleAriaLabel: 'Tipo de conta',
    modeAriaLabel: 'Modo de acesso',
    modeLogin: 'Entrar',
    modeRegister: 'Criar conta',
    titles: {
      login: 'マイ個人 — Portal de Acesso',
      cadastro: 'マイ個人 — Cadastro',
      reset: 'マイ個人 — Redefinir Senha',
    },
    roles: {
      individual: {
        label: 'Individual',
        benefits: ['Registro rápido', 'Resumo mensal claro', 'Acesso em qualquer tela'],
        loginTitle: 'Bem-vindo de volta',
        loginSubtitle: 'Entre com sua conta individual para continuar.',
        registerTitle: 'Crie sua conta individual',
        registerSubtitle: 'Comece a registrar suas horas com organização e precisão.',
        loginCta: 'Entrar como Individual',
        registerCta: 'Criar conta Individual',
      },
      gestor: {
        label: 'Empresa',
        benefits: ['Equipes e turnos', 'Aprovação simplificada', 'Relatórios confiáveis'],
        loginTitle: 'Acesso corporativo',
        loginSubtitle: 'Entre com o e-mail da sua organização para gerenciar equipes.',
        registerTitle: 'Cadastre sua empresa',
        registerSubtitle: 'Configure seu espaço corporativo para acompanhar jornadas com transparência.',
        loginCta: 'Entrar como Empresa',
        registerCta: 'Criar conta Empresarial',
      },
    },
    fields: {
      companyName: 'Nome da empresa ou equipe',
      companyPlaceholder: 'Ex.: Estúdio Akari Ltda.',
      fullNameInd: 'Nome completo',
      fullNameComp: 'Nome do responsável',
      fullNamePlaceholder: 'Seu nome completo',
      email: 'E-mail',
      emailIndPlaceholder: 'voce@exemplo.com',
      emailCompPlaceholder: 'nome@empresa.com',
      password: 'Senha',
      passwordPlaceholder: 'Digite sua senha',
      confirmPassword: 'Confirmar senha',
      confirmPlaceholder: 'Repita sua senha',
      showPwd: 'Mostrar senha',
      hidePwd: 'Ocultar senha',
      forgotPwd: 'Esqueci minha senha',
      acceptPrefix: 'Concordo com os',
      termsLink: 'Termos de Uso',
      and: 'e a',
      privacyLink: 'Política de Privacidade',
    },
    strength: {
      title: 'Força da senha',
      levels: { empty: 'Aguardando senha', weak: 'Fraca', fair: 'Razoável', good: 'Boa', strong: 'Forte' },
    },
    actions: {
      submitting: 'Verificando...',
      noAccount: 'Ainda não tem uma conta?',
      hasAccount: 'Já possui uma conta?',
      goRegister: 'Criar conta',
      goLogin: 'Fazer login',
      backLogin: 'Voltar para o login',
      sendRecovery: 'Enviar link de redefinição',
      resendRecovery: 'Enviar novamente',
      resending: 'Reenviando...',
      resentSuccess: 'Um novo link foi enviado para o seu e-mail.',
    },
    forgot: {
      title: 'Recuperar senha',
      subtitle: 'Informe o e-mail vinculado à sua conta para receber as instruções de redefinição.',
      sentTitle: 'Instruções enviadas',
      sentDesc: (email) => `Se existir uma conta associada a ${escapeHtml(email)}, você receberá um e-mail com o link para criar uma nova senha.`,
      sentHint: 'Verifique também a pasta de spam ou lixo eletrônico.',
    },
    validation: {
      companyReq: 'Informe o nome da empresa ou equipe.',
      nameReq: 'Informe seu nome completo.',
      emailReq: 'Informe seu endereço de e-mail.',
      emailInv: 'Digite um e-mail válido (ex.: nome@dominio.com).',
      pwdReq: 'Informe sua senha.',
      pwdMin: 'A senha deve ter pelo menos 6 caracteres.',
      confirmReq: 'Confirme sua senha.',
      pwdMismatch: 'As senhas não coincidem.',
      termsReq: 'Você precisa aceitar os termos para continuar.',
      banner: 'Revise os campos destacados antes de continuar.',
    },
    authErrors: {
      generic: 'Erro ao autenticar. Verifique seus dados.',
      rateLimit: 'Limite de tentativas excedido. Aguarde alguns minutos antes de tentar novamente.',
      invalidCredentials: 'E-mail ou senha incorretos. Verifique suas credenciais e tente novamente.',
      emailNotConfirmed: 'E-mail ainda não confirmado. Verifique sua caixa de entrada.',
      alreadyRegistered: 'Este e-mail já está cadastrado no sistema. Faça login.',
      userNotFound: 'Nenhuma conta encontrada com este e-mail.',
      weakPassword: 'A senha é muito fraca ou curta. Use pelo menos 6 caracteres.',
      invalidEmailFormat: 'Formato de e-mail inválido. Verifique o endereço digitado.',
      networkError: 'Erro de conexão com o servidor. Verifique sua internet e tente novamente.',
      expiredToken: 'O link de recuperação expirou ou é inválido. Solicite um novo link.',
      samePassword: 'A nova senha deve ser diferente da senha anterior.',
      signupDisabled: 'O cadastro de novas contas está temporariamente desativado.',
      userFetchFailed: 'Não foi possível obter os dados do usuário.',
      signupRedirect: 'Conta criada com sucesso! Acessando o painel...',
      signupConfirm: 'Conta criada com sucesso! Você já pode fazer login.',
      loginRedirect: 'Login realizado com sucesso! Redirecionando...',
    },
    legal: {
      termsTitle: 'Termos de Uso',
      termsBody: 'Ao criar uma conta no マイ個人, você concorda em utilizar a plataforma de forma responsável para registro e organização de horários pessoais ou corporativos.',
      privacyTitle: 'Política de Privacidade',
      privacyBody: 'Respeitamos sua privacidade. Seus registros e comprovantes são isolados por conta e protegidos via autenticação segura.',
      close: 'Fechar',
    },
    footer: {
      copyright: '© 2026 マイ個人',
      routeHint: 'Portal de acesso',
    },
    cadastro: {
      cardAriaLabel: 'Cadastro マイ個人',
      subtitle: 'Gestão de Horas e Organização Fiscal no Japão',
      roleIndividual: 'Individual',
      roleGestor: 'Gestor',
      headingIndividual: 'Criar Conta Individual',
      headingGestor: 'Criar Conta de Gestor',
      companyLabel: 'Nome da Empresa / Escritório',
      companyPlaceholder: 'Ex.: Tanaka Empreiteira / K.K.',
      nameLabelIndividual: 'Nome Completo',
      nameLabelGestor: 'Nome do Administrador / Responsável',
      namePlaceholder: 'Seu nome completo',
      emailLabel: 'E-mail',
      emailPlaceholder: 'seu@email.com',
      pwdLabel: 'Senha',
      pwdPlaceholder: 'Mínimo 6 caracteres',
      confirmLabel: 'Confirmar Senha',
      confirmPlaceholder: 'Repita a senha',
      btnIndividual: 'Criar Conta Individual',
      btnGestor: 'Criar Conta de Gestor',
      btnCreating: 'Criando conta...',
      hasAccount: 'Já tem conta?',
      loginAction: 'Entrar',
      footerHint: 'Cadastro',
      successSessionIndividual: 'Conta Individual criada com sucesso! Acessando o sistema...',
      successSessionGestor: 'Conta de Gestor criada com sucesso! Acessando o sistema...',
      successConfirmIndividual: 'Conta Individual criada com sucesso! Você já pode entrar com seu e-mail e senha.',
      successConfirmGestor: 'Conta de Gestor criada com sucesso! Você já pode entrar com seu e-mail e senha.',
      genericError: 'Erro ao criar conta. Verifique os dados informados.',
    },
    reset: {
      cardAriaLabel: 'Redefinição de senha マイ個人',
      recoverySubtitle: 'Recuperação de Acesso',
      createSubtitle: 'Criar Nova Senha',
      expiredTitle: 'Link Expirado ou Inválido',
      expiredFallbackDesc: 'O link de recuperação utilizado expirou ou é inválido. Solicite um novo link para redefinir sua senha.',
      backToLoginRequest: 'Voltar ao Login e Solicitar Novo Link',
      noSessionTitle: 'Acesso à Redefinição de Senha',
      noSessionDesc: 'Nenhum token de recuperação ativo foi detectado. Para alterar sua senha com segurança, utilize o link enviado ao seu e-mail ou solicite um novo link abaixo.',
      backToLoginLink: 'Voltar ao Login e Solicitar Link',
      formTitle: 'Defina sua nova senha',
      formSubtitle: 'Digite uma nova senha segura com no mínimo 6 caracteres.',
      newPasswordLabel: 'Nova Senha',
      newPasswordPlaceholder: 'Mínimo 6 caracteres',
      confirmPasswordLabel: 'Confirmar Nova Senha',
      confirmPasswordPlaceholder: 'Repita a nova senha',
      saveBtn: 'Salvar Nova Senha',
      savingBtn: 'Salvando nova senha...',
      cancelLink: 'Cancelar e ir para o Login',
      success: 'Senha atualizada com sucesso! Redirecionando para o login...',
      updateErrorFallback: 'Erro ao redefinir a senha. O link pode ter expirado.',
      footerHint: 'Recuperação de acesso',
    },
  },
  jp: {
    brand: 'マイ個人',
    jstLabel: '日本時間',
    langAriaLabel: '言語',
    switchToLight: 'ライトモードに切替',
    switchToDark: 'ダークモードに切替',
    roleAriaLabel: 'アカウント種別',
    modeAriaLabel: 'アクセス方法',
    modeLogin: 'ログイン',
    modeRegister: '新規登録',
    titles: {
      login: 'マイ個人 — アクセス画面',
      cadastro: 'マイ個人 — 新規登録',
      reset: 'マイ個人 — パスワード再設定',
    },
    roles: {
      individual: {
        label: '個人',
        benefits: ['すばやい打刻', '見やすい月次集計', 'どの画面でも快適'],
        loginTitle: 'おかえりなさい',
        loginSubtitle: '個人アカウントでログインして続けてください。',
        registerTitle: '個人アカウントを作成',
        registerSubtitle: '勤務時間や予定の整理をここから始めましょう。',
        loginCta: '個人としてログイン',
        registerCta: '個人アカウントを登録',
      },
      gestor: {
        label: '法人・チーム',
        benefits: ['チーム・シフト管理', 'スムーズな承認', '正確なレポート'],
        loginTitle: '法人ログイン',
        loginSubtitle: '組織のメールアドレスで管理画面へアクセスします。',
        registerTitle: '法人アカウントを作成',
        registerSubtitle: 'チーム全体の勤務状況を透明性高く管理できます。',
        loginCta: '法人としてログイン',
        registerCta: '法人アカウントを登録',
      },
    },
    fields: {
      companyName: '会社名・チーム名',
      companyPlaceholder: '例：株式会社あかりスタジオ',
      fullNameInd: 'お名前',
      fullNameComp: 'ご担当者名',
      fullNamePlaceholder: '例：林原 太郎',
      email: 'メールアドレス',
      emailIndPlaceholder: 'you@example.com',
      emailCompPlaceholder: 'name@company.jp',
      password: 'パスワード',
      passwordPlaceholder: 'パスワードを入力',
      confirmPassword: 'パスワード（確認）',
      confirmPlaceholder: 'もう一度入力してください',
      showPwd: 'パスワードを表示',
      hidePwd: 'パスワードを隠す',
      forgotPwd: 'パスワードをお忘れですか？',
      acceptPrefix: '以下に同意します：',
      termsLink: '利用規約',
      and: '・',
      privacyLink: 'プライバシーポリシー',
    },
    strength: {
      title: 'パスワード強度',
      levels: { empty: '入力待ち', weak: '弱い', fair: '普通', good: '良い', strong: '強い' },
    },
    actions: {
      submitting: '確認中...',
      noAccount: 'アカウントをお持ちでない方',
      hasAccount: 'すでにアカウントをお持ちの方',
      goRegister: '新規登録へ',
      goLogin: 'ログインへ',
      backLogin: 'ログイン画面に戻る',
      sendRecovery: '再設定リンクを送信',
      resendRecovery: '再送信する',
      resending: '再送信中...',
      resentSuccess: '再設定用のメールを再送信しました。',
    },
    forgot: {
      title: 'パスワードの再設定',
      subtitle: 'ご登録のメールアドレスを入力してください。再設定用の案内を送信します。',
      sentTitle: '送信を完了しました',
      sentDesc: (email) => `${escapeHtml(email)} が登録されている場合、パスワード再設定用のリンクをお送りします。`,
      sentHint: '届かない場合は迷惑メールフォルダもご確認ください。',
    },
    validation: {
      companyReq: '会社名またはチーム名を入力してください。',
      nameReq: 'お名前を入力してください。',
      emailReq: 'メールアドレスを入力してください。',
      emailInv: '有効なメールアドレスを入力してください。',
      pwdReq: 'パスワードを入力してください。',
      pwdMin: 'パスワードは6文字以上で入力してください。',
      confirmReq: '確認用パスワードを入力してください。',
      pwdMismatch: 'パスワードが一致しません。',
      termsReq: '利用規約とプライバシーポリシーへの同意が必要です。',
      banner: '入力内容をご確認のうえ、もう一度お試しください。',
    },
    authErrors: {
      generic: '認証に失敗しました。入力内容を確認してください。',
      rateLimit: '試行回数の上限に達しました。しばらく待ってから再度お試しください。',
      invalidCredentials: 'メールアドレスまたはパスワードが正しくありません。',
      emailNotConfirmed: 'メールアドレスが確認されていません。受信トレイをご確認ください。',
      alreadyRegistered: 'このメールアドレスは既に登録されています。ログインしてください。',
      userNotFound: 'このメールアドレスに該当するアカウントが見つかりません。',
      weakPassword: 'パスワードが短すぎるか脆弱です。6文字以上で入力してください。',
      invalidEmailFormat: 'メールアドレスの形式が正しくありません。入力内容をご確認ください。',
      networkError: '通信エラーが発生しました。インターネット接続をご確認のうえ再度お試しください。',
      expiredToken: '再設定リンクの有効期限が切れているか無効です。新しいリンクをご請求ください。',
      samePassword: '新しいパスワードは以前のものと異なる必要があります。',
      signupDisabled: '現在、新規アカウント登録は停止されています。',
      userFetchFailed: 'ユーザー情報を取得できませんでした。',
      signupRedirect: 'アカウントを作成しました。移動しています...',
      signupConfirm: '登録が完了しました。ログインできます。',
      loginRedirect: 'ログイン成功。リダイレクト中...',
    },
    legal: {
      termsTitle: '利用規約',
      termsBody: 'マイ個人 のアカウントを作成することで、個人または組織の時間管理目的での適切な利用に同意したものとみなされます。',
      privacyTitle: 'プライバシーポリシー',
      privacyBody: 'お客様の勤怠記録や領収書データはアカウントごとに安全に保護されます。',
      close: '閉じる',
    },
    footer: {
      copyright: '© 2026 マイ個人',
      routeHint: 'アクセス画面',
    },
    cadastro: {
      cardAriaLabel: 'マイ個人 新規登録',
      subtitle: '勤務時間記録・自営業者管理システム',
      roleIndividual: '個人',
      roleGestor: '管理者',
      headingIndividual: '個人アカウントを作成',
      headingGestor: '管理者アカウントを作成',
      companyLabel: '会社名・屋号',
      companyPlaceholder: '例：株式会社あかりスタジオ',
      nameLabelIndividual: 'お名前',
      nameLabelGestor: '管理者・ご担当者名',
      namePlaceholder: 'お名前を入力',
      emailLabel: 'メールアドレス',
      emailPlaceholder: 'you@example.com',
      pwdLabel: 'パスワード',
      pwdPlaceholder: '6文字以上',
      confirmLabel: 'パスワード（確認）',
      confirmPlaceholder: 'もう一度入力してください',
      btnIndividual: '個人アカウントを登録',
      btnGestor: '管理者アカウントを登録',
      btnCreating: 'アカウント作成中...',
      hasAccount: 'すでにアカウントをお持ちですか？',
      loginAction: 'ログイン',
      footerHint: '新規登録',
      successSessionIndividual: '個人アカウントを作成しました。システムへ移動しています...',
      successSessionGestor: '管理者アカウントを作成しました。システムへ移動しています...',
      successConfirmIndividual: '個人アカウントを作成しました。メールアドレスとパスワードでログインできます。',
      successConfirmGestor: '管理者アカウントを作成しました。メールアドレスとパスワードでログインできます。',
      genericError: 'アカウントの作成に失敗しました。入力内容をご確認ください。',
    },
    reset: {
      cardAriaLabel: 'マイ個人 パスワード再設定',
      recoverySubtitle: 'パスワード再設定',
      createSubtitle: '新しいパスワードの設定',
      expiredTitle: 'リンクの有効期限切れまたは無効',
      expiredFallbackDesc: '再設定用リンクの有効期限が切れているか無効です。新しいリンクをご請求ください。',
      backToLoginRequest: 'ログイン画面に戻り新しいリンクを請求',
      noSessionTitle: 'パスワード再設定へのアクセス',
      noSessionDesc: '有効な再設定トークンが検出されませんでした。安全にパスワードを変更するため、メールで届いたリンクをご利用いただくか、下から新しいリンクをご請求ください。',
      backToLoginLink: 'ログイン画面に戻りリンクを請求',
      formTitle: '新しいパスワードを設定',
      formSubtitle: '6文字以上の安全な新しいパスワードを入力してください。',
      newPasswordLabel: '新しいパスワード',
      newPasswordPlaceholder: '6文字以上',
      confirmPasswordLabel: '新しいパスワード（確認）',
      confirmPasswordPlaceholder: '新しいパスワードを再入力',
      saveBtn: '新しいパスワードを保存',
      savingBtn: '保存中...',
      cancelLink: 'キャンセルしてログインへ戻る',
      success: 'パスワードを更新しました。ログイン画面へ移動します...',
      updateErrorFallback: 'パスワードの再設定に失敗しました。リンクの有効期限が切れている可能性があります。',
      footerHint: 'パスワード再設定',
    },
  },
  en: {
    brand: 'マイ個人',
    jstLabel: 'JST',
    langAriaLabel: 'Language',
    switchToLight: 'Switch to light mode',
    switchToDark: 'Switch to dark mode',
    roleAriaLabel: 'Account type',
    modeAriaLabel: 'Access mode',
    modeLogin: 'Sign in',
    modeRegister: 'Create account',
    titles: {
      login: 'マイ個人 — Access Portal',
      cadastro: 'マイ個人 — Create Account',
      reset: 'マイ個人 — Reset Password',
    },
    roles: {
      individual: {
        label: 'Individual',
        benefits: ['Fast time logging', 'Clear monthly summary', 'Works on any screen'],
        loginTitle: 'Welcome back',
        loginSubtitle: 'Sign in with your individual account to continue.',
        registerTitle: 'Create your individual account',
        registerSubtitle: 'Start tracking your hours with clarity and precision.',
        loginCta: 'Sign in as Individual',
        registerCta: 'Create Individual account',
      },
      gestor: {
        label: 'Company',
        benefits: ['Teams and shifts', 'Simplified approval', 'Reliable reports'],
        loginTitle: 'Corporate access',
        loginSubtitle: 'Sign in with your organization email to manage teams.',
        registerTitle: 'Register your company',
        registerSubtitle: 'Set up your workspace to track team schedules transparently.',
        loginCta: 'Sign in as Company',
        registerCta: 'Create Company account',
      },
    },
    fields: {
      companyName: 'Company or team name',
      companyPlaceholder: 'e.g. Akari Studio Ltd.',
      fullNameInd: 'Full name',
      fullNameComp: 'Contact person name',
      fullNamePlaceholder: 'Your full name',
      email: 'Email',
      emailIndPlaceholder: 'you@example.com',
      emailCompPlaceholder: 'name@company.com',
      password: 'Password',
      passwordPlaceholder: 'Enter your password',
      confirmPassword: 'Confirm password',
      confirmPlaceholder: 'Repeat your password',
      showPwd: 'Show password',
      hidePwd: 'Hide password',
      forgotPwd: 'Forgot password?',
      acceptPrefix: 'I agree to the',
      termsLink: 'Terms of Use',
      and: 'and',
      privacyLink: 'Privacy Policy',
    },
    strength: {
      title: 'Password strength',
      levels: { empty: 'Waiting for password', weak: 'Weak', fair: 'Fair', good: 'Good', strong: 'Strong' },
    },
    actions: {
      submitting: 'Checking...',
      noAccount: "Don't have an account?",
      hasAccount: 'Already have an account?',
      goRegister: 'Create account',
      goLogin: 'Sign in',
      backLogin: 'Back to sign in',
      sendRecovery: 'Send reset link',
      resendRecovery: 'Send again',
      resending: 'Resending...',
      resentSuccess: 'A new link has been sent to your email.',
    },
    forgot: {
      title: 'Reset password',
      subtitle: 'Enter the email associated with your account to receive reset instructions.',
      sentTitle: 'Instructions sent',
      sentDesc: (email) => `If an account exists for ${escapeHtml(email)}, you will receive an email with a link to create a new password.`,
      sentHint: 'Please also check your spam or junk folder.',
    },
    validation: {
      companyReq: 'Enter your company or team name.',
      nameReq: 'Enter your full name.',
      emailReq: 'Enter your email address.',
      emailInv: 'Enter a valid email (e.g. name@domain.com).',
      pwdReq: 'Enter your password.',
      pwdMin: 'Password must be at least 6 characters.',
      confirmReq: 'Confirm your password.',
      pwdMismatch: 'Passwords do not match.',
      termsReq: 'You must accept the terms to continue.',
      banner: 'Please review the highlighted fields before continuing.',
    },
    authErrors: {
      generic: 'Authentication failed. Please check your details.',
      rateLimit: 'Too many attempts. Please wait a few minutes before trying again.',
      invalidCredentials: 'Incorrect email or password. Please check your credentials.',
      emailNotConfirmed: 'Email not confirmed yet. Please check your inbox.',
      alreadyRegistered: 'This email is already registered. Please sign in.',
      userNotFound: 'No account found with this email address.',
      weakPassword: 'Password is too weak or short. Use at least 6 characters.',
      invalidEmailFormat: 'Invalid email format. Please check the address entered.',
      networkError: 'Network connection error. Check your internet and try again.',
      expiredToken: 'The recovery link has expired or is invalid. Please request a new link.',
      samePassword: 'The new password must be different from your previous password.',
      signupDisabled: 'New account registration is currently disabled.',
      userFetchFailed: 'Could not retrieve user details.',
      signupRedirect: 'Account created! Opening dashboard...',
      signupConfirm: 'Account created! You can now sign in.',
      loginRedirect: 'Signed in successfully! Redirecting...',
    },
    legal: {
      termsTitle: 'Terms of Use',
      termsBody: 'By creating an account on マイ個人, you agree to use the platform responsibly for personal or corporate time tracking.',
      privacyTitle: 'Privacy Policy',
      privacyBody: 'We respect your privacy. Your records and receipts are isolated per account and protected by secure authentication.',
      close: 'Close',
    },
    footer: {
      copyright: '© 2026 マイ個人',
      routeHint: 'Access portal',
    },
    cadastro: {
      cardAriaLabel: 'マイ個人 Sign Up',
      subtitle: 'Time Tracking & Fiscal Management in Japan',
      roleIndividual: 'Individual',
      roleGestor: 'Manager',
      headingIndividual: 'Create Individual Account',
      headingGestor: 'Create Manager Account',
      companyLabel: 'Company / Office Name',
      companyPlaceholder: 'e.g. Akari Studio Ltd.',
      nameLabelIndividual: 'Full Name',
      nameLabelGestor: 'Administrator / Contact Name',
      namePlaceholder: 'Your full name',
      emailLabel: 'Email',
      emailPlaceholder: 'you@example.com',
      pwdLabel: 'Password',
      pwdPlaceholder: 'Minimum 6 characters',
      confirmLabel: 'Confirm Password',
      confirmPlaceholder: 'Repeat your password',
      btnIndividual: 'Create Individual Account',
      btnGestor: 'Create Manager Account',
      btnCreating: 'Creating account...',
      hasAccount: 'Already have an account?',
      loginAction: 'Sign in',
      footerHint: 'Sign up',
      successSessionIndividual: 'Individual account created! Opening dashboard...',
      successSessionGestor: 'Manager account created! Opening dashboard...',
      successConfirmIndividual: 'Individual account created! You can now sign in with your email and password.',
      successConfirmGestor: 'Manager account created! You can now sign in with your email and password.',
      genericError: 'Could not create account. Please check your details.',
    },
    reset: {
      cardAriaLabel: 'マイ個人 Password Reset',
      recoverySubtitle: 'Access Recovery',
      createSubtitle: 'Create New Password',
      expiredTitle: 'Expired or Invalid Link',
      expiredFallbackDesc: 'The recovery link has expired or is invalid. Please request a new link to reset your password.',
      backToLoginRequest: 'Back to Sign In and Request New Link',
      noSessionTitle: 'Password Reset Access',
      noSessionDesc: 'No active recovery token was detected. To safely change your password, use the link sent to your email or request a new link below.',
      backToLoginLink: 'Back to Sign In and Request Link',
      formTitle: 'Set your new password',
      formSubtitle: 'Enter a secure new password with at least 6 characters.',
      newPasswordLabel: 'New Password',
      newPasswordPlaceholder: 'Minimum 6 characters',
      confirmPasswordLabel: 'Confirm New Password',
      confirmPasswordPlaceholder: 'Repeat your new password',
      saveBtn: 'Save New Password',
      savingBtn: 'Saving new password...',
      cancelLink: 'Cancel and go to Sign In',
      success: 'Password updated successfully! Redirecting to sign in...',
      updateErrorFallback: 'Failed to reset password. The link may have expired.',
      footerHint: 'Access recovery',
    },
  },
  es: {
    brand: 'マイ個人',
    jstLabel: 'JST',
    langAriaLabel: 'Idioma',
    switchToLight: 'Activar modo claro',
    switchToDark: 'Activar modo oscuro',
    roleAriaLabel: 'Tipo de cuenta',
    modeAriaLabel: 'Modo de acceso',
    modeLogin: 'Iniciar sesión',
    modeRegister: 'Crear cuenta',
    titles: {
      login: 'マイ個人 — Portal de Acceso',
      cadastro: 'マイ個人 — Registro',
      reset: 'マイ個人 — Restablecer Contraseña',
    },
    roles: {
      individual: {
        label: 'Individual',
        benefits: ['Registro rápido', 'Resumen mensual claro', 'Acceso en cualquier pantalla'],
        loginTitle: 'Bienvenido de nuevo',
        loginSubtitle: 'Inicia sesión con tu cuenta individual para continuar.',
        registerTitle: 'Crea tu cuenta individual',
        registerSubtitle: 'Comienza a registrar tus horas con orden y precisión.',
        loginCta: 'Entrar como Individual',
        registerCta: 'Crear cuenta Individual',
      },
      gestor: {
        label: 'Empresa',
        benefits: ['Equipos y turnos', 'Aprobación simplificada', 'Informes confiables'],
        loginTitle: 'Acceso corporativo',
        loginSubtitle: 'Inicia sesión con el correo de tu organización para gestionar equipos.',
        registerTitle: 'Registra tu empresa',
        registerSubtitle: 'Configura tu espacio corporativo para seguir jornadas con transparencia.',
        loginCta: 'Entrar como Empresa',
        registerCta: 'Crear cuenta Empresarial',
      },
    },
    fields: {
      companyName: 'Nombre de la empresa o equipo',
      companyPlaceholder: 'Ej.: Estudio Akari S.L.',
      fullNameInd: 'Nombre completo',
      fullNameComp: 'Nombre del responsable',
      fullNamePlaceholder: 'Tu nombre completo',
      email: 'Correo electrónico',
      emailIndPlaceholder: 'tu@ejemplo.com',
      emailCompPlaceholder: 'nombre@empresa.com',
      password: 'Contraseña',
      passwordPlaceholder: 'Ingresa tu contraseña',
      confirmPassword: 'Confirmar contraseña',
      confirmPlaceholder: 'Repite tu contraseña',
      showPwd: 'Mostrar contraseña',
      hidePwd: 'Ocultar contraseña',
      forgotPwd: 'Olvidé mi contraseña',
      acceptPrefix: 'Acepto los',
      termsLink: 'Términos de Uso',
      and: 'y la',
      privacyLink: 'Política de Privacidad',
    },
    strength: {
      title: 'Seguridad de la contraseña',
      levels: { empty: 'Esperando contraseña', weak: 'Débil', fair: 'Aceptable', good: 'Buena', strong: 'Fuerte' },
    },
    actions: {
      submitting: 'Verificando...',
      noAccount: '¿Aún no tienes una cuenta?',
      hasAccount: '¿Ya tienes una cuenta?',
      goRegister: 'Crear cuenta',
      goLogin: 'Iniciar sesión',
      backLogin: 'Volver al inicio de sesión',
      sendRecovery: 'Enviar enlace de recuperación',
      resendRecovery: 'Enviar de nuevo',
      resending: 'Reenviando...',
      resentSuccess: 'Se ha enviado un nuevo enlace a tu correo.',
    },
    forgot: {
      title: 'Recuperar contraseña',
      subtitle: 'Ingresa el correo asociado a tu cuenta para recibir las instrucciones.',
      sentTitle: 'Instrucciones enviadas',
      sentDesc: (email) => `Si existe una cuenta asociada a ${escapeHtml(email)}, recibirás un correo con el enlace para crear una nueva contraseña.`,
      sentHint: 'Revisa también tu carpeta de spam o correo no deseado.',
    },
    validation: {
      companyReq: 'Ingresa el nombre de la empresa o equipo.',
      nameReq: 'Ingresa tu nombre completo.',
      emailReq: 'Ingresa tu correo electrónico.',
      emailInv: 'Ingresa un correo válido (ej.: nombre@dominio.com).',
      pwdReq: 'Ingresa tu contraseña.',
      pwdMin: 'La contraseña debe tener al menos 6 caracteres.',
      confirmReq: 'Confirma tu contraseña.',
      pwdMismatch: 'Las contraseñas no coinciden.',
      termsReq: 'Debes aceptar los términos para continuar.',
      banner: 'Revisa los campos resaltados antes de continuar.',
    },
    authErrors: {
      generic: 'Error al autenticar. Verifica tus datos.',
      rateLimit: 'Demasiados intentos. Espera unos minutos antes de volver a intentarlo.',
      invalidCredentials: 'Correo o contraseña incorrectos. Verifica tus credenciales.',
      emailNotConfirmed: 'Correo aún no confirmado. Revisa tu bandeja de entrada.',
      alreadyRegistered: 'Este correo ya está registrado. Inicia sesión.',
      userNotFound: 'No se encontró ninguna cuenta con este correo.',
      weakPassword: 'La contraseña es demasiado débil o corta. Usa al menos 6 caracteres.',
      invalidEmailFormat: 'Formato de correo inválido. Verifica la dirección ingresada.',
      networkError: 'Error de conexión con el servidor. Verifica tu internet e inténtalo de nuevo.',
      expiredToken: 'El enlace de recuperación ha expirado o no es válido. Solicita uno nuevo.',
      samePassword: 'La nueva contraseña debe ser diferente a la anterior.',
      signupDisabled: 'El registro de nuevas cuentas está deshabilitado temporalmente.',
      userFetchFailed: 'No se pudieron obtener los datos del usuario.',
      signupRedirect: '¡Cuenta creada! Accediendo al panel...',
      signupConfirm: '¡Cuenta creada! Ya puedes iniciar sesión.',
      loginRedirect: '¡Sesión iniciada! Redirigiendo...',
    },
    legal: {
      termsTitle: 'Términos de Uso',
      termsBody: 'Al crear una cuenta en マイ個人, aceptas usar la plataforma de forma responsable para el registro de horarios personales o corporativos.',
      privacyTitle: 'Política de Privacidad',
      privacyBody: 'Respetamos tu privacidad. Tus registros y comprobantes están aislados por cuenta y protegidos mediante autenticación segura.',
      close: 'Cerrar',
    },
    footer: {
      copyright: '© 2026 マイ個人',
      routeHint: 'Portal de acceso',
    },
    cadastro: {
      cardAriaLabel: 'Registro マイ個人',
      subtitle: 'Gestión de Horas y Organización Fiscal en Japón',
      roleIndividual: 'Individual',
      roleGestor: 'Gestor',
      headingIndividual: 'Crear Cuenta Individual',
      headingGestor: 'Crear Cuenta de Gestor',
      companyLabel: 'Nombre de la Empresa / Oficina',
      companyPlaceholder: 'Ej.: Estudio Akari S.L.',
      nameLabelIndividual: 'Nombre Completo',
      nameLabelGestor: 'Nombre del Administrador / Responsable',
      namePlaceholder: 'Tu nombre completo',
      emailLabel: 'Correo electrónico',
      emailPlaceholder: 'tu@ejemplo.com',
      pwdLabel: 'Contraseña',
      pwdPlaceholder: 'Mínimo 6 caracteres',
      confirmLabel: 'Confirmar Contraseña',
      confirmPlaceholder: 'Repite tu contraseña',
      btnIndividual: 'Crear Cuenta Individual',
      btnGestor: 'Crear Cuenta de Gestor',
      btnCreating: 'Creando cuenta...',
      hasAccount: '¿Ya tienes cuenta?',
      loginAction: 'Iniciar sesión',
      footerHint: 'Registro',
      successSessionIndividual: '¡Cuenta Individual creada con éxito! Accediendo al sistema...',
      successSessionGestor: '¡Cuenta de Gestor creada con éxito! Accediendo al sistema...',
      successConfirmIndividual: '¡Cuenta Individual creada con éxito! Ya puedes entrar con tu correo y contraseña.',
      successConfirmGestor: '¡Cuenta de Gestor creada con éxito! Ya puedes entrar con tu correo y contraseña.',
      genericError: 'Error al crear la cuenta. Verifica los datos ingresados.',
    },
    reset: {
      cardAriaLabel: 'Restablecer contraseña マイ個人',
      recoverySubtitle: 'Recuperación de Acceso',
      createSubtitle: 'Crear Nueva Contraseña',
      expiredTitle: 'Enlace Expirado o Inválido',
      expiredFallbackDesc: 'El enlace de recuperación ha expirado o no es válido. Solicita uno nuevo para restablecer tu contraseña.',
      backToLoginRequest: 'Volver al Inicio de Sesión y Solicitar Nuevo Enlace',
      noSessionTitle: 'Acceso a Restablecer Contraseña',
      noSessionDesc: 'No se detectó ningún token de recuperación activo. Para cambiar tu contraseña de forma segura, usa el enlace enviado a tu correo o solicita uno nuevo abajo.',
      backToLoginLink: 'Volver al Inicio de Sesión y Solicitar Enlace',
      formTitle: 'Define tu nueva contraseña',
      formSubtitle: 'Ingresa una nueva contraseña segura de al menos 6 caracteres.',
      newPasswordLabel: 'Nueva Contraseña',
      newPasswordPlaceholder: 'Mínimo 6 caracteres',
      confirmPasswordLabel: 'Confirmar Nueva Contraseña',
      confirmPasswordPlaceholder: 'Repite la nueva contraseña',
      saveBtn: 'Guardar Nueva Contraseña',
      savingBtn: 'Guardando nueva contraseña...',
      cancelLink: 'Cancelar e ir al Inicio de Sesión',
      success: '¡Contraseña actualizada con éxito! Redirigiendo al inicio de sesión...',
      updateErrorFallback: 'Error al restablecer la contraseña. El enlace puede haber expirado.',
      footerHint: 'Recuperación de acceso',
    },
  },
};

export function getAuthLocale() {
  try {
    const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (saved && AUTH_LOCALES.includes(saved)) return saved;
  } catch (e) { }
  return 'pt';
}

export function getBrandLang(locale = getAuthLocale()) {
  return (AUTH_LOCALE_META[locale] || AUTH_LOCALE_META.pt).htmlLang;
}

export function setAuthLocale(nextLocale, pageKey = 'login') {
  const normalized = AUTH_LOCALES.includes(nextLocale) ? nextLocale : getAuthLocale();
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, normalized);
  } catch (e) { }
  const meta = AUTH_LOCALE_META[normalized] || AUTH_LOCALE_META.pt;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = meta.htmlLang;
    const strings = AUTH_I18N[normalized] || AUTH_I18N.pt;
    document.title = strings.titles?.[pageKey] || strings.titles.login;
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('kojin:localechange', { detail: { locale: normalized } }));
  }
  return normalized;
}

export function getAuthStrings(locale = getAuthLocale()) {
  return AUTH_I18N[locale] || AUTH_I18N.pt;
}

export function mapAuthErrorKey(err) {
  if (err?.authErrorKey && AUTH_I18N.pt.authErrors[err.authErrorKey]) {
    return err.authErrorKey;
  }
  const raw = String(err?.message || err?.error_description || err || '');
  const lower = raw.toLowerCase();
  const code = String(err?.code || '').toLowerCase();
  const status = Number(err?.status || 0);

  if (
    err?.name === 'AuthRetryableFetchError' ||
    (status === 0 && (lower.includes('fetch') || lower.includes('network'))) ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network error') ||
    lower.includes('network request failed') ||
    lower.includes('load failed') ||
    lower.includes('econnrefused') ||
    lower.includes('timeout') ||
    lower.includes('offline')
  ) {
    return 'networkError';
  }
  if (
    status === 429 ||
    code === 'over_email_send_rate_limit' ||
    code === 'over_request_rate_limit' ||
    lower.includes('rate limit') ||
    lower.includes('over_email_send_rate_limit') ||
    lower.includes('too many requests') ||
    lower.includes('for security purposes, you can only request this after')
  ) {
    return 'rateLimit';
  }
  if (
    code === 'invalid_credentials' ||
    lower.includes('invalid login credentials') ||
    lower.includes('invalid_grant') ||
    lower.includes('invalid credentials')
  ) {
    return 'invalidCredentials';
  }
  if (code === 'email_not_confirmed' || lower.includes('email not confirmed')) {
    return 'emailNotConfirmed';
  }
  if (
    code === 'user_already_exists' ||
    code === 'email_exists' ||
    lower.includes('already registered') ||
    lower.includes('user already exists') ||
    lower.includes('already been registered') ||
    lower.includes('email already')
  ) {
    return 'alreadyRegistered';
  }
  if (code === 'user_not_found' || lower.includes('user not found') || lower.includes('no user found')) {
    return 'userNotFound';
  }
  if (
    code === 'weak_password' ||
    lower.includes('weak password') ||
    lower.includes('password should be at least') ||
    lower.includes('password is too short') ||
    lower.includes('password must be')
  ) {
    return 'weakPassword';
  }
  if (
    code === 'validation_failed' ||
    lower.includes('invalid email') ||
    lower.includes('unable to validate email') ||
    lower.includes('email address is invalid') ||
    lower.includes('invalid format')
  ) {
    return 'invalidEmailFormat';
  }
  if (
    code === 'otp_expired' ||
    code === 'session_not_found' ||
    lower.includes('expired') ||
    lower.includes('otp_expired') ||
    lower.includes('invalid token') ||
    lower.includes('auth session missing') ||
    lower.includes('link de recuperação expirado')
  ) {
    return 'expiredToken';
  }
  if (code === 'same_password' || lower.includes('new password should be different')) {
    return 'samePassword';
  }
  if (code === 'signup_disabled' || lower.includes('signups not allowed')) {
    return 'signupDisabled';
  }
  return 'generic';
}

export function mapAuthError(err, locale = getAuthLocale()) {
  const key = mapAuthErrorKey(err);
  const msgs = getAuthStrings(locale).authErrors;
  return msgs[key] || msgs.generic;
}

export function renderAuthLangSwitcher(locale = getAuthLocale()) {
  const t = getAuthStrings(locale);
  return `
    <div role="group" aria-label="${escapeHtml(t.langAriaLabel)}" class="liquid-track lg-lang-group">
      ${AUTH_LOCALES.map((loc) => {
        const meta = AUTH_LOCALE_META[loc];
        const active = locale === loc;
        return `<button type="button" data-locale="${loc}" class="lg-lang-btn ${active ? 'liquid-thumb is-active' : ''}" aria-pressed="${active}" title="${meta.label}">${meta.code}</button>`;
      }).join('')}
    </div>
  `;
}

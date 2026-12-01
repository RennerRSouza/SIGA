from datetime import date, timedelta
from django import forms
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.core.validators import StepValueValidator
from .models import (
    Empresa, Usuario, ClasseAtivo, RegraOperacionalMobile,
    Funcionario, Terceirizado, TipoOperador,
    ParametrosLocacao, SolicitacaoInteresse, NotificacaoInterna
)


class LimiteInatividadeForm(forms.Form):
    dias = forms.IntegerField(
        min_value=1, max_value=3650, required=False, label='Dias de inatividade',
        widget=forms.NumberInput(attrs={'class': 'form-control form-control-sm', 'placeholder': 'Desativado'}),
    )

# ==============================================================================
# ONBOARDING (EMPRESA + GESTOR)
# ==============================================================================
class ConviteGestorForm(forms.Form):
    email = forms.EmailField(label='E-mail do novo gestor', widget=forms.EmailInput(attrs={'class': 'form-control'}))


class CadastroEmpresaForm(forms.Form):
    razao_social = forms.CharField(max_length=255, label="Razão social")
    subdominio = forms.SlugField(
        max_length=63,
        label="Identificador (subdomínio)",
        help_text="Apenas letras minúsculas, números e hífen. Ex: prime-eventos",
    )
    first_name = forms.CharField(max_length=150, label="Nome")
    last_name = forms.CharField(max_length=150, label="Sobrenome")
    email = forms.EmailField(label="E-mail")
    username = forms.CharField(max_length=150, label="Usuário de acesso")
    password1 = forms.CharField(widget=forms.PasswordInput, label="Senha")
    password2 = forms.CharField(widget=forms.PasswordInput, label="Confirmar senha")

    def __init__(self, *args, convite=None, **kwargs):
        super().__init__(*args, **kwargs)
        if convite:
            self.fields['email'].initial = convite.email
            self.fields['email'].disabled = True
            if convite.empresa_id:
                del self.fields['razao_social']
                del self.fields['subdominio']
        for field in self.fields.values():
            field.widget.attrs.setdefault('class', 'form-control')

    def clean_subdominio(self):
        sub = self.cleaned_data['subdominio'].lower()
        schema = sub.replace('-', '_')
        if Empresa.objects.filter(subdominio=sub).exists() or Empresa.objects.filter(schema_name=schema).exists():
            raise ValidationError("Este identificador já está em uso.")
        return sub

    def clean_username(self):
        username = self.cleaned_data['username']
        if Usuario.objects.filter(username__iexact=username).exists():
            raise ValidationError("Este nome de usuário já existe.")
        return username

    def clean(self):
        cleaned = super().clean()
        p1, p2 = cleaned.get('password1'), cleaned.get('password2')
        if p1 and p2 and p1 != p2:
            self.add_error('password2', "As senhas não conferem.")
        elif p1:
            try:
                validate_password(p1, user=Usuario(
                    username=cleaned.get('username', ''),
                    email=cleaned.get('email', ''),
                    first_name=cleaned.get('first_name', ''),
                    last_name=cleaned.get('last_name', ''),
                ))
            except ValidationError as e:
                self.add_error('password1', e)
        return cleaned


# ==============================================================================
# CATÁLOGO DE ATIVOS (UC03)
# ==============================================================================
class ClasseAtivoForm(forms.ModelForm):
    class Meta:
        model = ClasseAtivo
        fields = [
            'nome_classe', 'somente_manual', 'codigo_yolo', 'categoria', 'descricao',
            'limite_minimo_itens', 'limite_maximo_itens', 'estoque_total', 'imagem_referencia'
        ]
        labels = {
            'nome_classe': 'Nome do Ativo',
            'codigo_yolo': 'Objeto reconhecido pela IA',
            'categoria': 'Categoria',
            'descricao': 'Descrição do Ativo (Opcional)',
            'limite_minimo_itens': 'Qtd. Mínima por Solicitação',
            'limite_maximo_itens': 'Qtd. Máxima por Solicitação',
            'imagem_referencia': 'Foto de Referência (Opcional)',
        }
        widgets = {
            'descricao': forms.Textarea(attrs={'rows': 3, 'placeholder': 'Detalhes, dimensões ou observações sobre o ativo...'}),
        }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        for field in self.fields.values():
            field.widget.attrs.setdefault('class', 'form-control')
        self.fields['codigo_yolo'].widget.attrs['list'] = 'catalogo-ia'
        self.fields['somente_manual'].widget.attrs['class'] = 'form-check-input'
        from .catalogo_ia import CLASSES_IA
        self.catalogo_ia = CLASSES_IA
        if not self.instance.pk:
            self.initial.setdefault('somente_manual', True)

    def clean_imagem_referencia(self):
        image = self.cleaned_data.get('imagem_referencia')
        if getattr(image, 'image', None):
            if image.size > 5 * 1024 * 1024:
                raise forms.ValidationError('A imagem deve ter até 5 MB.')
            if image.image.format not in {'JPEG', 'PNG', 'GIF', 'WEBP'}:
                raise forms.ValidationError('Envie uma imagem JPEG, PNG, GIF ou WebP.')
        return image

    def clean_nome_classe(self):
        name = self.cleaned_data['nome_classe']
        if self.instance.empresa_id and ClasseAtivo.objects.filter(
            empresa_id=self.instance.empresa_id, nome_classe__iexact=name,
        ).exclude(pk=self.instance.pk).exists():
            raise forms.ValidationError('Já existe um ativo com esse nome no catálogo.')
        return name

    def clean_codigo_yolo(self):
        from .catalogo_ia import CLASSES_POR_CODIGO
        if self.cleaned_data.get('somente_manual'):
            return ''
        code = self.cleaned_data['codigo_yolo'].strip().lower()
        if code and code not in CLASSES_POR_CODIGO and code != self.instance.codigo_yolo:
            raise ValidationError('Selecione um objeto do catálogo de IA.')
        if code and self.instance.empresa_id and ClasseAtivo.objects.filter(
            empresa_id=self.instance.empresa_id, codigo_yolo__iexact=code,
        ).exclude(pk=self.instance.pk).exists():
            raise ValidationError('Já existe um ativo com esse código no catálogo.')
        return code


# ==============================================================================
# REGRAS OPERACIONAIS MOBILE (UC02 / UML RegraOperacionalForm)
# ==============================================================================
class RegraOperacionalForm(forms.ModelForm):
    class Meta:
        model = RegraOperacionalMobile
        fields = [
            'tolerancia_erro_ia_pct',
            'limite_edicao_manual_pct',
            'exige_justificativa',
            'limite_horario_ativo',
            'horario_inicio',
            'horario_fim',
        ]
        labels = {
            'tolerancia_erro_ia_pct': 'Margem para Auditoria (%)',
            'limite_edicao_manual_pct': 'Limite Máximo de Edição Manual (%)',
            'exige_justificativa': 'Exigir Justificativa em Divergências',
            'limite_horario_ativo': 'Aplicar limite de horário',
            'horario_inicio': 'Horário Inicial Permitido',
            'horario_fim': 'Horário Limite',
        }
        widgets = {
            'horario_inicio': forms.TimeInput(format='%H:%M', attrs={'type': 'time', 'step': '60'}),
            'horario_fim': forms.TimeInput(format='%H:%M', attrs={'type': 'time', 'step': '60'}),
        }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        for name in ('tolerancia_erro_ia_pct', 'limite_edicao_manual_pct'):
            field = self.fields[name]
            field.validators.append(StepValueValidator(1, message='Informe um percentual inteiro.'))
            field.widget.attrs['step'] = 1
            value = self.initial.get(name)
            if value is not None and value == int(value):
                self.initial[name] = int(value)
        for name, field in self.fields.items():
            if not isinstance(field.widget, forms.CheckboxInput):
                field.widget.attrs.setdefault('class', 'form-control')
            else:
                field.widget.attrs.setdefault('class', 'form-check-input')


# ==============================================================================
# GESTÃO DE USUÁRIOS E EQUIPE (UC01)
# ==============================================================================
class UsuarioCreateForm(forms.Form):
    first_name = forms.CharField(max_length=150, label="Nome")
    last_name = forms.CharField(max_length=150, label="Sobrenome")
    username = forms.CharField(max_length=150, label="Nome de Usuário")
    email = forms.EmailField(label="E-mail")
    password = forms.CharField(widget=forms.PasswordInput, label="Senha Inicial")
    tipo_operador = forms.ChoiceField(
        choices=[
            (TipoOperador.FUNCIONARIO, 'Funcionário'),
            (TipoOperador.TERCEIRIZADO, 'Terceirizado'),
        ],
        label="Tipo de Operador / Perfil"
    )

    # Campos específicos para Funcionário
    matricula = forms.CharField(max_length=50, required=False, label="Matrícula")
    departamento = forms.CharField(max_length=100, required=False, label="Departamento")

    # Campos específicos para Terceirizado
    empresa_prestadora = forms.CharField(max_length=150, required=False, label="Empresa Prestadora")
    tipo_contrato = forms.ChoiceField(
        choices=Terceirizado.TipoContrato.choices,
        required=False,
        label="Tipo de Contrato"
    )
    dias_acesso_ano = forms.IntegerField(
        required=False,
        initial=365,
        min_value=1,
        max_value=366,
        label="Limite de Dias de Acesso / Ano"
    )
    data_fim_contrato = forms.DateField(
        widget=forms.DateInput(attrs={'type': 'date'}),
        required=False,
        label="Data Fim do Contrato"
    )

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        for field in self.fields.values():
            field.widget.attrs.setdefault('class', 'form-control')

    def clean_username(self):
        u = self.cleaned_data['username']
        if Usuario.objects.filter(username__iexact=u).exists():
            raise ValidationError("Este nome de usuário já está em uso.")
        return u

    def clean(self):
        data = super().clean()
        password = data.get('password')
        if password:
            try:
                validate_password(password, user=Usuario(
                    username=data.get('username', ''),
                    first_name=data.get('first_name', ''),
                    last_name=data.get('last_name', ''),
                    email=data.get('email', ''),
                ))
            except ValidationError as error:
                self.add_error('password', error)
        if data.get('tipo_operador') == TipoOperador.FUNCIONARIO and data.get('username'):
            matricula = data.get('matricula') or f"MAT-{data['username']}"
            if len(matricula) > 50:
                self.add_error('matricula', 'Informe uma matrícula de até 50 caracteres.')
            elif Funcionario.objects.filter(matricula=matricula).exists():
                self.add_error('matricula', 'Esta matrícula já está em uso.')
            else:
                data['matricula'] = matricula
        return data

# ==============================================================================
# PILAR 1: VITRINE PARAMETRIZADA & MANIFESTAÇÃO DE INTERESSE (RFQ)
# ==============================================================================
class ParametrosLocacaoForm(forms.ModelForm):
    class Meta:
        model = ParametrosLocacao
        fields = ['regiao', 'dias_antecedencia_min', 'prazo_frete_dias_uteis', 'disclaimer_legal']
        labels = {
            'regiao': 'Cidade e Região de Atendimento',
            'dias_antecedencia_min': 'Antecedência Mínima para Reserva (Dias)',
            'prazo_frete_dias_uteis': 'Prazo Estimado de Logística/Frete (Dias)',
            'disclaimer_legal': 'Termo / Disclaimer Legal do Portal Público',
        }
        widgets = {
            'disclaimer_legal': forms.Textarea(attrs={'rows': 3}),
        }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        for field in self.fields.values():
            field.widget.attrs.setdefault('class', 'form-control')


class SolicitacaoInteresseForm(forms.ModelForm):
    class Meta:
        model = SolicitacaoInteresse
        fields = [
            'nome_solicitante', 'documento', 'telefone_whatsapp', 'email_solicitante',
            'cep_evento', 'endereco_evento', 'localizacao',
            'data_inicio_evento', 'data_fim_evento', 'observacoes_cliente',
            'aceita_atualizacoes_email', 'aceita_atualizacoes_whatsapp',
        ]
        widgets = {
            'data_inicio_evento': forms.DateInput(attrs={'type': 'date'}),
            'data_fim_evento': forms.DateInput(attrs={'type': 'date'}),
            'localizacao': forms.TextInput(attrs={'placeholder': 'link do Google Maps e ponto de referência'}),
            'observacoes_cliente': forms.Textarea(attrs={'rows': 3, 'placeholder': 'Horário desejado de montagem, restrições de acesso ao local, etc.'}),
            'aceita_atualizacoes_email': forms.CheckboxInput(attrs={'class': 'form-check-input', 'role': 'switch'}),
            'aceita_atualizacoes_whatsapp': forms.CheckboxInput(attrs={'class': 'form-check-input', 'role': 'switch'}),
        }

    def __init__(self, *args, empresa=None, **kwargs):
        super().__init__(*args, **kwargs)
        self.empresa = empresa
        for field in self.fields.values():
            field.widget.attrs.setdefault('class', 'form-control')

    def clean(self):
        cleaned = super().clean()
        dt_inicio = cleaned.get('data_inicio_evento')
        dt_fim = cleaned.get('data_fim_evento')

        if dt_inicio and dt_fim:
            if dt_fim < dt_inicio:
                self.add_error('data_fim_evento', "A data de término não pode ser anterior à data de início.")

            # Regra de Negócio: Validação de antecedência mínima configurada pela locadora
            dias_min = 3
            if self.empresa and hasattr(self.empresa, 'parametros_locacao'):
                dias_min = self.empresa.parametros_locacao.dias_antecedencia_min

            data_minima = date.today() + timedelta(days=dias_min)
            if dt_inicio < data_minima:
                self.add_error(
                    'data_inicio_evento',
                    f"Esta locadora exige antecedência mínima de {dias_min} dia(s) para análise logística (a partir de {data_minima:%d/%m/%Y})."
                )
        return cleaned


# ==============================================================================
# PILAR 2: COMUNICADOS E NOTIFICAÇÕES INTERNAS (NETWORKING)
# ==============================================================================
class NotificacaoInternaForm(forms.ModelForm):
    class Meta:
        model = NotificacaoInterna
        fields = ['destinatario', 'tipo', 'solicitacao', 'titulo', 'mensagem']
        labels = {
            'destinatario': 'Destinatário (Vazio = Mural Geral da Equipe)',
            'tipo': 'Categoria do Aviso',
            'solicitacao': 'Solicitação aprovada (opcional)',
            'titulo': 'Título do Comunicado / Tarefa',
            'mensagem': 'Conteúdo da Mensagem',
        }
        widgets = {
            'mensagem': forms.Textarea(attrs={'rows': 3}),
        }

    def __init__(self, *args, empresa=None, **kwargs):
        super().__init__(*args, **kwargs)
        self.fields['destinatario'].queryset = Usuario.objects.filter(
            empresa=empresa, status_ativo=True, is_active=True,
        )
        self.fields['solicitacao'].queryset = SolicitacaoInteresse.objects.filter(
            empresa=empresa, status__in=(
                SolicitacaoInteresse.StatusEsteira.VIABILIDADE_APROVADA,
                SolicitacaoInteresse.StatusEsteira.PROPOSTA_ENVIADA,
            ),
        )
        for field in self.fields.values():
            field.widget.attrs.setdefault('class', 'form-control')

    def clean(self):
        data = super().clean()
        if data.get('tipo') != NotificacaoInterna.TipoNotificacao.TAREFA_OPERACIONAL and data.get('solicitacao'):
            self.add_error('solicitacao', 'Selecione uma tarefa de campo para vincular a solicitação.')
        if data.get('destinatario') and data['destinatario'].bloqueado_por_inatividade():
            self.add_error('destinatario', 'O destinatário está bloqueado por inatividade.')
        return data

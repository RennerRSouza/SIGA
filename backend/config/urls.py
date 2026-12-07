"""
Roteamento principal do SIGA Web Admin e API Mobile.
"""

from django.contrib import admin
from django.urls import path, include
from django.conf import settings
from django.http import HttpResponse
from django.views.decorators.http import require_safe
from django.contrib.auth import views as auth_views
from siga_core.media import protected_media, catalog_image

from siga_core.views import (
    # API Mobile (IA)
    LoginMobileAPIView,
    SincronizacaoAPIView,
    RevogarInventarioAPIView,
    StatusInventarioAPIView,
    CatalogoAtivosAPIView,
    RegraOperacionalMobileAPIView,
    TarefasMobileAPIView,
    AceitarTarefaMobileAPIView,

    # Auth & Dashboard
    SigaLoginView,
    CadastroEmpresaView,
    ConvitesGestorView,
    DashboardView,

    # Inventários & Auditoria (UC04)
    InventarioListView,
    AuditoriaInventarioView,

    # Catálogo de Ativos (UC03)
    ClasseAtivoListView,
    ClasseAtivoCreateView,
    ClasseAtivoUpdateView,
    ClasseAtivoDeleteView,
    LimiteInatividadeView,

    # Usuários & Equipe (UC01)
    UsuarioListView,
    UsuarioCreateView,
    UsuarioToggleStatusView,

    # Regras Operacionais (UC02)
    RegraOperacionalView,

    # Dispositivos Móveis (UC05)
    DispositivoListView,
    DispositivoToggleStatusView,

    # Pilares Extras (Vitrine RFQ, Notificações/Digest, Webhook WhatsApp & Audit Trail)
    PortalVitrinePublicaView,
    SolicitacaoListView,
    SolicitacaoTriagemUpdateView,
    CentralNotificacoesView,
    WhatsAppWebhookAPIView,
)

@require_safe
def health(request):
    return HttpResponse('ok', content_type='text/plain')


urlpatterns = [
    path('healthz/', health, name='health'),
    path('media/<path:name>', protected_media, name='protected_media'),
    # 1. Dashboard Principal
    path('', DashboardView.as_view(), name='dashboard'),
    path('dashboard/', DashboardView.as_view(), name='dashboard_alias'),

    # 2. Inventários e Auditoria (UC04)
    path('inventarios/', InventarioListView.as_view(), name='inventario_list'),
    path('inventarios/<uuid:inventario_id>/', AuditoriaInventarioView.as_view(), name='inventario_auditar'),

    # 3. Catálogo de Ativos (UC03)
    path('ativos/', ClasseAtivoListView.as_view(), name='ativo_list'),
    path('ativos/novo/', ClasseAtivoCreateView.as_view(), name='ativo_novo'),
    path('ativos/<int:pk>/editar/', ClasseAtivoUpdateView.as_view(), name='ativo_editar'),
    path('ativos/<int:pk>/excluir/', ClasseAtivoDeleteView.as_view(), name='ativo_excluir'),

    # 4. Gestão de Usuários (UC01)
    path('usuarios/', UsuarioListView.as_view(), name='usuario_list'),
    path('usuarios/novo/', UsuarioCreateView.as_view(), name='usuario_novo'),
    path('usuarios/<uuid:pk>/status/', UsuarioToggleStatusView.as_view(), name='usuario_status'),
    path('usuarios/inatividade/', LimiteInatividadeView.as_view(
        campo='dias_inatividade_terceirizado', destino='usuario_list',
    ), name='usuario_inatividade'),

    # 5. Regras Operacionais da IA Mobile (UC02)
    path('regras/', RegraOperacionalView.as_view(), name='regras_config'),

    # 6. Dispositivos Móveis Homologados (UC05)
    path('dispositivos/', DispositivoListView.as_view(), name='dispositivo_list'),
    path('dispositivos/<uuid:pk>/status/', DispositivoToggleStatusView.as_view(), name='dispositivo_status'),
    path('dispositivos/inatividade/', LimiteInatividadeView.as_view(
        campo='dias_inatividade_dispositivo', destino='dispositivo_list',
    ), name='dispositivo_inatividade'),

    # 7. Autenticação e Onboarding Web
    path('login/', SigaLoginView.as_view(), name='login'),
    path('logout/', auth_views.LogoutView.as_view(), name='logout'),
    path('cadastro-empresa/', CadastroEmpresaView.as_view(), name='cadastro_empresa'),
    path('convites/aceitar/<slug:token>/', CadastroEmpresaView.as_view(), name='aceitar_convite_gestor'),
    path('usuarios/convites/', ConvitesGestorView.as_view(), name='convites_gestor'),

    # 8. Django Admin Tradicional
    path('admin/', admin.site.urls),

    # 11. Pilares Extras: Vitrine Pública RFQ, Triagem, Notificações & Webhook WhatsApp
    path('portal/<slug:subdominio>/', PortalVitrinePublicaView.as_view(), name='portal_vitrine'),
    path('portal/<slug:subdominio>/ativos/<int:pk>/imagem/', catalog_image, name='portal_ativo_imagem'),
    path('solicitacoes/', SolicitacaoListView.as_view(), name='solicitacao_list'),
    path('solicitacoes/<uuid:pk>/status/', SolicitacaoTriagemUpdateView.as_view(), name='solicitacao_status'),
    path('notificacoes/', CentralNotificacoesView.as_view(), name='central_notificacoes'),
]

if settings.MOBILE_API_ENABLED:
    urlpatterns += [
        path('api-auth/', include('rest_framework.urls')),
        path('api/login/', LoginMobileAPIView.as_view(), name='api_login'),
        path('api/sincronizar/', SincronizacaoAPIView.as_view(), name='api_sincronizar'),
        path('api/inventarios/<uuid:pk>/revogar/', RevogarInventarioAPIView.as_view(), name='api_inventario_revogar'),
        path('api/inventarios/<uuid:pk>/', StatusInventarioAPIView.as_view(), name='api_inventario_status'),
        path('api/catalogo/', CatalogoAtivosAPIView.as_view(), name='api_catalogo'),
        path('api/regras/', RegraOperacionalMobileAPIView.as_view(), name='api_regras'),
        path('api/tarefas/', TarefasMobileAPIView.as_view(), name='api_tarefas'),
        path('api/tarefas/<uuid:pk>/aceitar/', AceitarTarefaMobileAPIView.as_view(), name='api_tarefa_aceitar'),
    ]

if settings.WHATSAPP_WEBHOOK_ENABLED:
    urlpatterns += [
        path('api/webhooks/whatsapp/', WhatsAppWebhookAPIView.as_view(), name='webhook_whatsapp'),
    ]

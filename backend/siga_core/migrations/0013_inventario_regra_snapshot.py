from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('siga_core', '0012_alter_dispositivomovel_uuid_dispositivo_and_more')]

    operations = [
        migrations.AddField(
            model_name='inventario',
            name='regra_snapshot',
            field=models.JSONField(blank=True, editable=False, null=True),
        ),
    ]

import React, {useState} from 'react';
import {Text, View} from 'react-native';
import {container} from '../../core/di/container';
import type {ResumoLegado} from '../../data/datasources/SqliteContagemDataSource';
import {PrimaryButton} from './PrimaryButton';
import {formatarDataHoraPtBr} from '../utils/dateFormat';

export function ArquivoLegado() {
  const [linhas, setLinhas] = useState<ResumoLegado[] | null>(null);
  const [erro, setErro] = useState('');
  const consultar = async () => {
    setErro('');
    try {
      setLinhas(await container.repo.listarLegadosLocais());
    } catch {
      setErro('Falha ao consultar os registros anteriores neste aparelho.');
    }
  };
  return (
    <View>
      <PrimaryButton variant="ghost" label={linhas ? 'Fechar registros anteriores' : 'Consultar registros anteriores à atualização'}
        onPress={linhas ? () => setLinhas(null) : consultar} />
      {!!erro && <Text>{erro}</Text>}
      {linhas && <Text>{linhas.length
        ? 'Arquivo local de origem não identificada. Disponível apenas para consulta.'
        : 'Nenhum registro anterior à atualização.'}</Text>}
      {linhas?.map(linha => (
        <Text key={linha.id}>
          {formatarDataHoraPtBr(linha.criado_em)} · {linha.total_confirmado} itens · {linha.sincronizado ? 'Envio registrado' : 'Sem envio confirmado'}
        </Text>
      ))}
    </View>
  );
}

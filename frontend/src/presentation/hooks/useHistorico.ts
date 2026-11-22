import {useFocusEffect} from '@react-navigation/native';
import {useCallback, useState} from 'react';
import {container} from '../../core/di/container';
import {Contagem} from '../../domain/entities/Contagem';

export function useHistorico() {
  const [items, setItems] = useState<Contagem[]>([]);

  const recarregar = useCallback(async () => {
    try {
      const lista = await container.listarContagens.execute();
      setItems(lista);
    } catch {
      setItems([]);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      recarregar();
    }, [recarregar]),
  );

  return {items, recarregar};
}

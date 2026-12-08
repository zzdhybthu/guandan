import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Build the original decision classes without loading its Android UI.
export async function buildShanghai(checkout, folder) {
  const root = join(checkout, 'Poker/app/src/main/java/wanganxin/com/poker/GameLogic');
  const sources = ['OutCard/ComputerRemindCard', 'OutCard/CrushPreCard', 'OutCard/OutCardStyle',
    'OutCard/OutCardStyleEnum', 'OutCard/PlayerRemindCard', 'entity/Card'].map(p => join(root, p + '.java'));
  const hash = createHash('sha256');
  for (const file of sources) hash.update(await readFile(file));
  if (hash.digest('hex') !== 'b1e933b169ed5d4bb94fe8319097205a7aaf5e003de8568a5e231a13197d0746') {
    throw Error('Use WangAnXin/poker at bbade4fbaffc5dc9c72c664e1514f39d767cc827');
  }
  const people = join(folder, 'People.java'), operator = join(folder, 'PeopleOperator.java');
  await writeFile(people, `package wanganxin.com.poker.GameLogic.entity;
import java.util.*;
import wanganxin.com.poker.GameLogic.OutCard.OutCardStyleEnum;
public class People {
  public List<Card> deck = new ArrayList<>(), htCards = new ArrayList<>();
  public OutCardStyleEnum htStyle = OutCardStyleEnum.CANT_OUT;
}`);
  await writeFile(operator, `package wanganxin.com.poker.GameLogic.Operator;
import java.util.*;
import wanganxin.com.poker.GameLogic.entity.Card;
public class PeopleOperator {
  public static void updateCardNum(List<Card> cards) {
    cards.sort(Card.CompareModeCardSize);
    int[] counts = new int[18];
    for (Card card : cards) counts[card.cardSize]++;
    for (Card card : cards) card.sameCardNum = counts[card.cardSize];
  }
}`);
  const main = fileURLToPath(new URL('./ShanghaiTable.java', import.meta.url));
  execFileSync('java', ['-m', 'jdk.compiler/com.sun.tools.javac.Main', '-encoding', 'UTF-8',
    '-d', folder, ...sources, people, operator, main], { stdio: 'inherit' });
  return folder;
}

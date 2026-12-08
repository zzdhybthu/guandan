import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import wanganxin.com.poker.GameLogic.Operator.PeopleOperator;
import wanganxin.com.poker.GameLogic.OutCard.ComputerRemindCard;
import wanganxin.com.poker.GameLogic.entity.Card;

public class ShanghaiTable {
    static List<Card> readCards(int[] data, int offset) {
        List<Card> cards = new ArrayList<>();
        for (int i = 1; i <= data[offset]; i++) {
            int code = data[offset + i], id = code % 128;
            cards.add(new Card(code / 128, (id % 54) / 13, id, 0));
        }
        PeopleOperator.updateCardNum(cards);
        return cards;
    }

    @SuppressWarnings("unchecked")
    public static void main(String[] args) throws Exception {
        BufferedReader input = new BufferedReader(new InputStreamReader(System.in));
        String line;
        while ((line = input.readLine()) != null) {
            int[] data = Arrays.stream(line.substring(1,line.length()-1).split(",")).mapToInt(Integer::parseInt).toArray();
            List<Card>[] hands = new List[4];
            int offset = 3;
            for (int seat = 0; seat < 4; seat++) {
                hands[seat] = readCards(data,offset);
                offset += 1 + hands[seat].size();
            }
            List<Card> table = readCards(data,offset);
            boolean fallback = false;
            List<Card> move;
            try {
                move = ComputerRemindCard.AIOutCard(hands,data[0],data[1],data[2],table);
            } catch (IndexOutOfBoundsException missingFeed) {
                // Upstream's farmer-feed branch can index -1 for a missing
                // pair. Reuse its own solo play routine on the same hand.
                fallback = true;
                move = ComputerRemindCard.AIOutCard(hands,data[2],data[1],data[2],table);
            }
            String cards = Arrays.toString(move.stream().mapToInt(c -> c.cardIndex).toArray());
            System.out.println("{\"cards\":" + cards + ",\"fallback\":" + fallback + "}");
        }
    }
}

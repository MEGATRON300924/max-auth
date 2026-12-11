import { prisma } from "../src/database/prisma";
import { userRepository } from "../src/repositories/user.repository";

jest.mock("../src/database/prisma", () => ({
  prisma: { user: { findFirst: jest.fn(), findUnique: jest.fn() } },
}));

const findFirst = prisma.user.findFirst as jest.Mock;

describe("userRepository case-insensitive username lookup", () => {
  beforeEach(() => jest.clearAllMocks());

  it("looks up a username without regard to case", async () => {
    findFirst.mockResolvedValue({ id: "owner-id", username: "zionopaaje" });

    await userRepository.findByUsername("ZionOpaaje");

    expect(findFirst).toHaveBeenCalledWith({
      where: { username: { equals: "ZionOpaaje", mode: "insensitive" } },
    });
  });

  it("uses a case-insensitive username match for login identifiers", async () => {
    findFirst.mockResolvedValue({ id: "owner-id", username: "zionopaaje" });

    await userRepository.findByIdentifier("ZionOpaaje");

    expect(findFirst).toHaveBeenCalledWith({
      where: {
        OR: [
          { email: "zionopaaje" },
          { username: { equals: "ZionOpaaje", mode: "insensitive" } },
        ],
      },
    });
  });
});

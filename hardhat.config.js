require("@nomicfoundation/hardhat-toolbox");
require("dotenv").config();

const PHAROS_RPC_URL = process.env.PHAROS_RPC_URL || "https://atlantic.dplabs-internal.com";
const PRIVATE_KEY_A = process.env.PRIVATE_KEY_A;

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.25",
    settings: {
      optimizer: {
        enabled: true,
        runs: 200,
      },
    },
  },
  networks: {
    hardhat: {
      chainId: 688689,
    },
    atlantic: {
      url: PHAROS_RPC_URL,
      chainId: 688689,
      accounts: PRIVATE_KEY_A ? [PRIVATE_KEY_A] : [],
    },
  },
};

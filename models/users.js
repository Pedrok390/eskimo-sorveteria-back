const mongoose = require("mongoose");
const bcrypt = require('bcryptjs')

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true
    },

    email: {
      type: String,
      required: true,
      unique: true
    },

    password: {
      type: String,
      required: true,
      select: false
    },

    role: {
      type: String,
      enum: ["employee", "owner"],
      default: "employee"
    },

    store: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Store",
      default: null,
      index: true
    },

    temporaryPasswordFormat: {
      type: String,
      enum: [
        "legacy",
        "numeric_v1",
        "recovery_verified"
      ],
      default: "legacy",
      select: false
    },

    temporaryPasswordAttempts: {
      type: Number,
      default: 0,
      min: 0,
      select: false
    },

    passwordRecovery: {
      type: new mongoose.Schema({
        id: String,
        hash: String,
        status: {
          type: String,
          enum: ["sending", "sent", "failed"]
        },
        attempts: {
          type: Number,
          default: 0
        },
        expiresAt: Date
      }, {
        _id: false
      }),
      default: null,
      select: false
    },

    recoveryRequestVersion: {
      type: Number,
      default: 0,
      select: false
    },

    recoveryWindowStartedAt: {
      type: Date,
      default: null,
      select: false
    },

    recoveryRequestCount: {
      type: Number,
      default: 0,
      select: false
    },

    recoveryLastRequestedAt: {
      type: Date,
      default: null,
      select: false
    },

    invitationStatus: {

      type: String,

      enum: [

        "not_required",

        "sending",

        "sent",

        "failed"
      ],

      default: "not_required"

    },

    mustChangePassword: {

      type: Boolean,

      default: false

    },

    temporaryPasswordExpiresAt: {

      type: Date,

      default: null,

      select: false

    },

    temporaryPasswordIssuedAt: {

      type: Date,

      default: null,

      select: false

    },

    authVersion: {

      type: Number,

      default: 0,

      min: 0,

      validate: Number.isSafeInteger,

      select: false

    },

    active: {
      type: Boolean,
      default: true
    }
  },
  {
    timestamps: true
  }
);
userSchema.statics.findUserByCredentials = function (email, password) {
  return this.findOne({ email }).select('+password')
    .then((user) => {
      if (!user) {
        return Promise.reject(new Error('Senha ou e-mail incorreto'));
      }

      return bcrypt.compare(password, user.password)
        .then((matched) => {
          if (!matched) {
            return Promise.reject(new Error('Senha ou e-mail incorreto'));
          }

          return user;
        });
    });
};
module.exports = mongoose.model("User", userSchema);